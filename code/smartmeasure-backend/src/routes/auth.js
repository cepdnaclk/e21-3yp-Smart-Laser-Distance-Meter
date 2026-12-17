const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const pool = require('../db/db');
const { normalizeEmail } = require('../utils/email');

const router = express.Router();

// POST /auth/register
router.post('/register', async (req, res) => {
  try {
    const { password } = req.body;
    const email = normalizeEmail(req.body.email);

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    // Check if email already exists in database
    const existing = await pool.query(
      'SELECT id FROM users WHERE lower(email) = $1', [email]
    );
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: 'Email already registered' });
    }

    // Hash password before saving
    const passwordHash = await bcrypt.hash(password, 10);

    // Insert into PostgreSQL users table
    const result = await pool.query(
      'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email',
      [email, passwordHash]
    );

    res.status(201).json({
      message: 'Registration successful',
      user: result.rows[0]
    });

  } catch (err) {
    // Two registrations of the same email at once: the unique index on
    // lower(email) (migration 008) rejects the second one.
    if (err.code === '23505') {
      return res.status(409).json({ error: 'Email already registered' });
    }
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /auth/login
router.post('/login', async (req, res) => {
  try {
    const { password } = req.body;
    const email = normalizeEmail(req.body.email);

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required' });
    }

    // Find user by email in database
    const result = await pool.query(
      'SELECT * FROM users WHERE lower(email) = $1 ORDER BY id', [email]
    );

    // Compare entered password with stored hash. Usually one row; a database
    // from before migration 008 may hold the same email in two letter cases,
    // so log in to whichever account the password belongs to.
    let user = null;
    for (const row of result.rows) {
      if (await bcrypt.compare(password, row.password_hash)) {
        user = row;
        break;
      }
    }
    if (!user) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    // Create JWT token
    const token = jwt.sign(
      { userId: user.id, email: user.email },
      process.env.JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.json({
      message: 'Login successful',
      token: token,
      user: { id: user.id, email: user.email }
    });

  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;