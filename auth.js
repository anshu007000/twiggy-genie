import { randomBytes, randomUUID, randomInt, scryptSync, createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { query } from './db.js';
import { sendEmail } from './email.js';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'];
const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'];

const DEMO = 'testuser';

// We never store real passwords or tokens, only scrambled versions (hashes)
const hashPassword = (password, salt = randomBytes(16).toString('hex')) =>
  `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
const passwordMatches = (password, stored) =>
  timingSafeEqual(Buffer.from(hashPassword(password, stored.split(':')[0])), Buffer.from(stored));
const hashToken = (token) => createHash('sha256').update(token).digest('hex');

async function newToken(userId) {
  const token = randomBytes(32).toString('hex');
  await query(`INSERT INTO tokens VALUES ($1, $2, now() + interval '60 days')`,
    [hashToken(token), userId]);
  return token;
}

// Returns an error message, or null if the profile is fine
export const LIKES = ['Spicy', 'Sweet', 'North Indian', 'South Indian', 'Chinese', 'Biryani', 'Street Food', 'Seafood', 'Healthy', 'Desserts'];

function problem({ city, diet, allergens, budget }) {
  if (!CITIES.includes(city)) return 'Unknown city';
  if (!DIETS.includes(diet)) return 'Unknown diet';
  if (!Array.isArray(allergens) || !allergens.every((a) => ALLERGENS.includes(a)))
    return 'Unknown allergen';
  if (!Number.isInteger(budget) || budget < 0 || budget > 100000)
    return 'Budget must be a whole number from 0 to 100000'; // 0 = no budget
  return null;
}

async function createUser(email, password, p) {
  const { rows } = await query(
    `INSERT INTO users (email, password_hash, city, address, diet, allergens, budget,
       name, phone, username)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
    [email, hashPassword(password), p.city, p.address || '', p.diet, p.allergens, p.budget,
      p.name || null, p.phone || null, p.username || null]);
  return rows[0].id;
}

// Put this in front of any route that needs a logged-in user
export async function requireUser(req, res, next) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  const { rows } = await query(
    `SELECT u.id, u.name, u.username, u.phone, u.email, u.city, u.address, u.diet, u.allergens, u.budget, u.likes
     FROM tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1 AND t.expires_at > now()`, [hashToken(token)]);
  if (!rows[0]) return res.status(401).json({ error: 'Please log in' });
  req.user = rows[0];
  next();
}

export const auth = express.Router();

// Emails a 6-digit code. The ticket says which sign-in the code belongs to
async function sendCode(userId, email, purpose = 'login') {
  const recent = await query(
    `SELECT 1 FROM codes WHERE user_id = $1 AND expires_at > now() + interval '9 minutes'`, [userId]);
  if (recent.rows[0]) return null; // at most one code per minute
  const code = String(randomInt(100000, 1000000));
  const ticket = randomUUID();
  await query('DELETE FROM codes WHERE user_id = $1', [userId]);
  await query(`INSERT INTO codes (ticket, user_id, code_hash, purpose, expires_at)
    VALUES ($1, $2, $3, $4, now() + interval '10 minutes')`,
    [ticket, userId, hashToken(code), purpose]);
  await sendEmail(email, code);
  return ticket;
}

const codeReply = (res, ticket) => ticket
  ? res.json({ ticket })
  : res.status(429).json({ error: 'Please wait a minute before asking for another code' });

auth.post('/signup', async (req, res) => {
  const body = req.body || {};
  const text = (key) => String(body[key] || '').trim();
  const p = { ...body, name: text('name'), phone: text('phone'), address: text('address'),
    email: text('email').toLowerCase(), username: text('username').toLowerCase() };
  const password = String(body.password || '');

  let error = null;
  if (!p.name || !p.address) error = 'Enter your name and address';
  else if (!/^[6-9][0-9]{9}$/.test(p.phone)) error = 'Enter a 10-digit mobile number';
  else if (!/^[^ @]+@[^ @]+[.][^ @]+$/.test(p.email)) error = 'Enter a valid email';
  // a letter is required so a username can never look like a phone number
  else if (!/^(?=.*[a-z])[a-z0-9]{5,20}$/.test(p.username))
    error = 'Username: 5 to 20 letters and numbers, with at least one letter';
  else if (password.length < 8) error = 'Password needs 8 or more characters';
  else error = problem(p);
  if (error) return res.status(400).json({ error });

  // Forget older sign-ups that were never verified, so they don't block these details
  await query(`DELETE FROM users u WHERE NOT verified
    AND (email = $1 OR phone = $2 OR username = $3)
    AND NOT EXISTS (SELECT 1 FROM tokens t WHERE t.user_id = u.id)`,
    [p.email, p.phone, p.username]);
  try {
    const id = await createUser(p.email, password, p);
    codeReply(res, await sendCode(id, p.email));
  } catch (e) {
    if (e.code !== '23505') throw e; // 23505 = already used
    res.status(409).json({ error: 'That email, phone or username is already in use' });
  }
});

// Step 1 of login: email, phone or username, plus password
auth.post('/login', async (req, res) => {
  if (await devLogin(req, res)) return;
  const id = String(req.body?.identifier || '').trim().toLowerCase();
  const { rows } = await query(`SELECT id, email, username, password_hash FROM users
    WHERE email = $1 OR username = $1 OR phone = $1`, [id]);
  const user = rows[0];
  if (!user || !passwordMatches(String(req.body?.password || ''), user.password_hash))
    return res.status(401).json({ error: 'Wrong details or password' });
  // The public test account for the organisers skips the email code
  if (user.username === DEMO) return res.json({ token: await newToken(user.id) });
  codeReply(res, await sendCode(user.id, user.email));
});

// Returns the user id if the code is right (5 tries, 10 minutes), otherwise null
async function checkCode(ticket, code, purpose) {
  const { rows } = await query(`UPDATE codes SET attempts = attempts + 1
    WHERE ticket = $1 AND purpose = $2 AND attempts < 5 AND expires_at > now()
    RETURNING user_id, code_hash`, [String(ticket), purpose]);
  if (!rows[0] || rows[0].code_hash !== hashToken(String(code).trim())) return null;
  if (purpose !== 'reset') await query('DELETE FROM codes WHERE ticket = $1', [String(ticket)]);
  return rows[0].user_id;
}

// Step 2 of sign up and login
auth.post('/verify', async (req, res) => {
  const { ticket = '', code = '' } = req.body || {};
  const userId = await checkCode(ticket, code, 'login');
  if (!userId) return res.status(401).json({ error: 'Wrong or expired code' });
  await query('UPDATE users SET verified = true WHERE id = $1', [userId]);
  res.json({ token: await newToken(userId) });
});

auth.post('/forgot', async (req, res) => {
  const id = String(req.body?.identifier || '').trim().toLowerCase();
  const { rows } = await query(`SELECT id, email, username FROM users
    WHERE email = $1 OR username = $1 OR phone = $1`, [id]);
  // Same kind of answer when there is no account, so this screen reveals nothing
  if (!rows[0] || rows[0].username === DEMO) return res.json({ ticket: randomUUID() });
  codeReply(res, await sendCode(rows[0].id, rows[0].email, 'reset'));
});

auth.post('/reset', async (req, res) => {
  const { ticket = '', code = '' } = req.body || {};
  const password = String(req.body?.password || '');
  if (password.length < 8)
    return res.status(400).json({ error: 'Password needs 8 or more characters' });
  const userId = await checkCode(ticket, code, 'reset');
  if (!userId) return res.status(401).json({ error: 'Wrong or expired code' });
  const { rows } = await query('SELECT password_hash FROM users WHERE id = $1', [userId]);
  if (passwordMatches(password, rows[0].password_hash))
    return res.status(400).json({ error: 'New password must be different from your old one' });
  await query('DELETE FROM codes WHERE ticket = $1', [String(ticket)]);
  await query('UPDATE users SET password_hash = $1, verified = true WHERE id = $2',
    [hashPassword(password), userId]);
  await query('DELETE FROM tokens WHERE user_id = $1', [userId]); // log out everywhere
  res.json({ token: await newToken(userId) });
});

auth.post('/logout', requireUser, async (req, res) => {
  const token = req.headers.authorization.replace('Bearer ', '');
  await query('DELETE FROM tokens WHERE token_hash = $1', [hashToken(token)]);
  res.json({ ok: true });
});

export async function createDemoUser() {
  const password = process.env.DEMO_PASSWORD;
  if (!password) return;
  await query(`INSERT INTO users (email, password_hash, city, address, diet, allergens,
      budget, name, phone, username, verified)
    VALUES ('testuser@demo.local', $1, 'Pune', 'Test street 1', 'veg', '{peanut}',
      500, 'Test User', '0000000000', $2, true)
    ON CONFLICT (username) DO UPDATE SET password_hash = $1`, [hashPassword(password), DEMO]);
}

// Required by the organisers' tests: a fresh user with the given profile
auth.post('/eval/token', async (req, res) => {
  const profile = { allergens: [], ...req.body };
  const error = problem(profile);
  if (error) return res.status(400).json({ error });
  const id = await createUser(`${randomUUID()}@eval.local`, randomUUID(), profile);
  res.json({ token: await newToken(id) });
});

auth.get('/me', requireUser, (req, res) => res.json(req.user));

// Edit profile. Email and username stay fixed
auth.put('/me', requireUser, async (req, res) => {
  const b = req.body || {};
  const name = String(b.name || '').trim();
  const address = String(b.address ?? req.user.address ?? '').trim(); // edited on its own page
  const phone = String(b.phone || '').trim() || null;
  const budget = b.budget ?? req.user.budget; // the budget is now set from the cart
  let error = problem({ ...b, budget });
  if (!name) error = 'Enter your name';
  else if (!phone) error = 'Enter your mobile number';
  else if (phone !== req.user.phone && !/^[6-9][0-9]{9}$/.test(phone))
    error = 'Enter a 10-digit mobile number';
  if (error) return res.status(400).json({ error });
  try {
    await query(`UPDATE users SET name = $1, phone = $2, address = $3, city = $4,
      diet = $5, allergens = $6, budget = $7, likes = $8 WHERE id = $9`,
      [name, phone, address, b.city, b.diet, b.allergens, budget,
        Array.isArray(b.likes) ? LIKES.filter((l) => b.likes.includes(l)) : req.user.likes, req.user.id]);
    res.json({ ok: true });
  } catch (e) {
    if (e.code !== '23505') throw e;
    res.status(409).json({ error: 'That phone number is already in use. Nothing was saved' });
  }
});

auth.put('/me/budget', requireUser, async (req, res) => {
  const budget = req.body?.budget;
  const error = problem({ ...req.user, budget });
  if (error) return res.status(400).json({ error });
  await query('UPDATE users SET budget = $1 WHERE id = $2', [budget, req.user.id]);
  res.json({ ok: true });
});

// Shortcut for my own laptop only. It is off on the live server.
async function devLogin(req, res) {
  const { DEV_LOGIN, RENDER } = process.env;
  const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
  if (!DEV_LOGIN || RENDER || !local || req.body?.identifier !== DEV_LOGIN) return false;
  const { rows } = await query(`INSERT INTO users
      (email, password_hash, city, address, diet, allergens, budget, name, username, verified)
    VALUES ('dev@localhost', $1, 'Pune', 'My laptop', 'nonveg', '{peanut}', 500, 'Anshu', 'dev-anshu', true)
    ON CONFLICT (username) DO UPDATE SET verified = true RETURNING id`, [hashPassword(randomUUID())]);
  res.json({ token: await newToken(rows[0].id) });
  return true;
}
