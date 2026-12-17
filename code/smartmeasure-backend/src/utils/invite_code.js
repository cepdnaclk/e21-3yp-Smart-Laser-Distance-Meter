const crypto = require('crypto');

// 32 symbols, without look-alikes (0/O, 1/I), so codes are easy to read out.
// 32 divides 256, so `byte % 32` is uniform.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 8;
const MAX_ATTEMPTS = 5;

function generateInviteCode() {
  const bytes = crypto.randomBytes(CODE_LENGTH);
  let code = '';
  for (const b of bytes) code += ALPHABET[b % ALPHABET.length];
  return code;
}

// True when a query failed because the invite code is already taken.
function isInviteCodeCollision(err) {
  return err && err.code === '23505' &&
    /invite_code/.test(`${err.constraint || ''} ${err.detail || ''}`);
}

// Runs insert(code) with a fresh code, retrying when the code is taken.
// Inside a transaction pass the client: each attempt is wrapped in a
// savepoint, because a failed statement otherwise aborts the transaction.
async function withUniqueInviteCode(insert, client = null) {
  for (let attempt = 1; ; attempt++) {
    const code = generateInviteCode();
    if (client) await client.query('SAVEPOINT invite_code');
    try {
      const result = await insert(code);
      if (client) await client.query('RELEASE SAVEPOINT invite_code');
      return result;
    } catch (err) {
      if (client) await client.query('ROLLBACK TO SAVEPOINT invite_code');
      if (!isInviteCodeCollision(err) || attempt >= MAX_ATTEMPTS) throw err;
    }
  }
}

// Only the owner may see a project's invite code; strip it for anyone else.
function hideInviteCode(project, userId) {
  if (!project || project.user_id === userId) return project;
  const { invite_code, ...rest } = project; // eslint-disable-line no-unused-vars
  return rest;
}

module.exports = { generateInviteCode, withUniqueInviteCode, hideInviteCode };
