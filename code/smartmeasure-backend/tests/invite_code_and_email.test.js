// tests/invite_code_and_email.test.js
// Invite codes (generation, retry on collision, hidden from non-owners) and
// case-insensitive emails in /auth and /projects.

const request = require('supertest');
const express = require('express');

jest.mock('../src/db/db', () => ({ query: jest.fn(), connect: jest.fn() }));
jest.mock('../src/middleware/auth_middleware', () => (req, res, next) => {
  req.user = { userId: 1 };
  next();
});
jest.mock('bcryptjs');

const pool = require('../src/db/db');
const bcrypt = require('bcryptjs');
const {
  generateInviteCode, withUniqueInviteCode, hideInviteCode,
} = require('../src/utils/invite_code');
const { normalizeEmail } = require('../src/utils/email');

process.env.JWT_SECRET = 'test-secret';

const app = express();
app.use(express.json());
app.use('/auth', require('../src/routes/auth'));
app.use('/projects', require('../src/routes/projects'));
app.use('/sync', require('../src/routes/sync'));

const collision = () => Object.assign(new Error('duplicate key'), {
  code: '23505', constraint: 'projects_invite_code_key',
});

beforeEach(() => jest.resetAllMocks());

describe('generateInviteCode', () => {
  test('8 characters, no look-alike symbols', () => {
    for (let i = 0; i < 200; i++) {
      expect(generateInviteCode()).toMatch(/^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{8}$/);
    }
  });
});

describe('withUniqueInviteCode', () => {
  test('retries with a new code when the code is taken', async () => {
    const insert = jest.fn()
      .mockRejectedValueOnce(collision())
      .mockResolvedValueOnce({ rows: [{ id: 1 }] });
    const result = await withUniqueInviteCode(insert);
    expect(result.rows[0].id).toBe(1);
    expect(insert).toHaveBeenCalledTimes(2);
    expect(insert.mock.calls[0][0]).not.toBe(insert.mock.calls[1][0]);
  });

  test('inside a transaction, rolls back to a savepoint before retrying', async () => {
    const client = { query: jest.fn().mockResolvedValue({}) };
    const insert = jest.fn()
      .mockRejectedValueOnce(collision())
      .mockResolvedValueOnce({ rows: [{ id: 2 }] });
    await withUniqueInviteCode(insert, client);
    expect(client.query.mock.calls.map(([sql]) => sql)).toEqual([
      'SAVEPOINT invite_code',
      'ROLLBACK TO SAVEPOINT invite_code',
      'SAVEPOINT invite_code',
      'RELEASE SAVEPOINT invite_code',
    ]);
  });

  test('does not retry other errors', async () => {
    const insert = jest.fn().mockRejectedValue(new Error('boom'));
    await expect(withUniqueInviteCode(insert)).rejects.toThrow('boom');
    expect(insert).toHaveBeenCalledTimes(1);
  });

  test('gives up after 5 collisions', async () => {
    const insert = jest.fn().mockRejectedValue(collision());
    await expect(withUniqueInviteCode(insert)).rejects.toMatchObject({ code: '23505' });
    expect(insert).toHaveBeenCalledTimes(5);
  });
});

describe('invite code is only visible to the owner', () => {
  test('hideInviteCode keeps it for the owner and strips it for others', () => {
    const p = { id: 1, user_id: 1, invite_code: 'ABCD2345' };
    expect(hideInviteCode(p, 1).invite_code).toBe('ABCD2345');
    expect(hideInviteCode(p, 2)).not.toHaveProperty('invite_code');
  });

  test('GET /projects/shared does not return invite codes', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{ id: 10, user_id: 2, name: 'P', invite_code: 'SECRET22', role: 'editor' }],
    });
    const res = await request(app).get('/projects/shared');
    expect(res.status).toBe(200);
    expect(res.body[0]).not.toHaveProperty('invite_code');
    expect(res.body[0].name).toBe('P');
  });

  test('GET /sync/download hides the code from a collaborator', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: 10, user_id: 2, invite_code: 'SECRET22' }] })
      .mockResolvedValue({ rows: [] });
    const res = await request(app).get('/sync/download/10');
    expect(res.status).toBe(200);
    expect(res.body.project).not.toHaveProperty('invite_code');
  });

  test('GET /sync/updates hides the code from a collaborator', async () => {
    pool.query
      .mockResolvedValueOnce({
        rows: [{ id: 10, user_id: 2, invite_code: 'SECRET22', updated_at: new Date() }],
      })
      .mockResolvedValue({ rows: [] });
    const res = await request(app).get('/sync/updates/10');
    expect(res.status).toBe(200);
    expect(res.body.project).not.toHaveProperty('invite_code');
  });

  test('POST /projects retries when the generated code is taken', async () => {
    pool.query
      .mockRejectedValueOnce(collision())
      .mockResolvedValueOnce({ rows: [{ id: 5, name: 'Room' }] });
    const res = await request(app).post('/projects').send({ name: 'Room', local_id: 1 });
    expect(res.status).toBe(201);
    expect(pool.query).toHaveBeenCalledTimes(2);
  });
});

describe('emails are case-insensitive', () => {
  test('normalizeEmail trims and lowercases', () => {
    expect(normalizeEmail('  Alice@X.com ')).toBe('alice@x.com');
  });

  test('register stores the lowercased email and checks with lower()', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [] })
      .mockResolvedValueOnce({ rows: [{ id: 1, email: 'alice@x.com' }] });
    bcrypt.hash.mockResolvedValueOnce('hash');
    const res = await request(app)
      .post('/auth/register').send({ email: 'Alice@X.com', password: 'pass123' });
    expect(res.status).toBe(201);
    expect(pool.query.mock.calls[0][0]).toContain('lower(email) = $1');
    expect(pool.query.mock.calls[0][1]).toEqual(['alice@x.com']);
    expect(pool.query.mock.calls[1][1][0]).toBe('alice@x.com');
  });

  test('register returns 409 when a parallel registration wins the race', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [] })
      .mockRejectedValueOnce(Object.assign(new Error('dup'), { code: '23505' }));
    bcrypt.hash.mockResolvedValueOnce('hash');
    const res = await request(app)
      .post('/auth/register').send({ email: 'a@x.com', password: 'pass123' });
    expect(res.status).toBe(409);
  });

  test('login matches regardless of letter case', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [{ id: 3, email: 'alice@x.com', password_hash: 'h' }],
    });
    bcrypt.compare.mockResolvedValueOnce(true);
    const res = await request(app)
      .post('/auth/login').send({ email: 'ALICE@x.com', password: 'pass123' });
    expect(res.status).toBe(200);
    expect(pool.query.mock.calls[0][1]).toEqual(['alice@x.com']);
  });

  test('login picks the account whose password matches when old data has two cases', async () => {
    pool.query.mockResolvedValueOnce({
      rows: [
        { id: 3, email: 'Alice@x.com', password_hash: 'h1' },
        { id: 4, email: 'alice@x.com', password_hash: 'h2' },
      ],
    });
    bcrypt.compare.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const res = await request(app)
      .post('/auth/login').send({ email: 'alice@x.com', password: 'pass123' });
    expect(res.status).toBe(200);
    expect(res.body.user.id).toBe(4);
  });

  test('edit-access finds the collaborator regardless of letter case', async () => {
    pool.query
      .mockResolvedValueOnce({ rows: [{ id: 10 }] })
      .mockResolvedValueOnce({ rows: [{ id: 7 }] })
      .mockResolvedValueOnce({});
    const res = await request(app)
      .patch('/projects/10/edit-access').send({ email: 'Bob@X.com', can_edit: true });
    expect(res.status).toBe(200);
    expect(pool.query.mock.calls[1][1]).toEqual(['bob@x.com']);
  });
});
