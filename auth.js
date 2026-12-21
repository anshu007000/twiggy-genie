import { randomBytes, randomUUID, scryptSync, createHash, timingSafeEqual } from 'node:crypto';
import express from 'express';
import { query } from './db.js';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'];
const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'];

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
function problem({ city, diet, allergens, budget }) {
  if (!CITIES.includes(city)) return 'Unknown city';
  if (!DIETS.includes(diet)) return 'Unknown diet';
  if (!Array.isArray(allergens) || !allergens.every((a) => ALLERGENS.includes(a)))
    return 'Unknown allergen';
  if (!Number.isInteger(budget) || budget <= 0) return 'Budget must be a whole number above 0';
  return null;
}

async function createUser(email, password, p) {
  const { rows } = await query(
    `INSERT INTO users (email, password_hash, city, address, diet, allergens, budget)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [email, hashPassword(password), p.city, p.address || '', p.diet, p.allergens, p.budget]);
  return rows[0].id;
}

// Put this in front of any route that needs a logged-in user
export async function requireUser(req, res, next) {
  const token = (req.headers.authorization || '').replace('Bearer ', '');
  const { rows } = await query(
    `SELECT u.id, u.email, u.city, u.address, u.diet, u.allergens, u.budget
     FROM tokens t JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1 AND t.expires_at > now()`, [hashToken(token)]);
  if (!rows[0]) return res.status(401).json({ error: 'Please log in' });
  req.user = rows[0];
  next();
}

export const auth = express.Router();

auth.post('/signup', async (req, res) => {
  const body = req.body || {};
  const email = String(body.email || '').trim().toLowerCase();
  const password = String(body.password || '');
  if (!email.includes('@') || password.length < 8)
    return res.status(400).json({ error: 'Enter an email and a password of 8+ characters' });
  const error = problem(body);
  if (error) return res.status(400).json({ error });
  try {
    const id = await createUser(email, password, body);
    res.json({ token: await newToken(id) });
  } catch (e) {
    if (e.code !== '23505') throw e; // 23505 = email already used
    res.status(409).json({ error: 'That email already has an account' });
  }
});

auth.post('/login', async (req, res) => {
  const { email = '', password = '' } = req.body || {};
  const { rows } = await query('SELECT id, password_hash FROM users WHERE email = $1',
    [String(email).trim().toLowerCase()]);
  if (!rows[0] || !passwordMatches(String(password), rows[0].password_hash))
    return res.status(401).json({ error: 'Wrong email or password' });
  res.json({ token: await newToken(rows[0].id) });
});

// Required by the organisers' tests: a fresh user with the given profile
auth.post('/eval/token', async (req, res) => {
  const profile = { allergens: [], ...req.body };
  const error = problem(profile);
  if (error) return res.status(400).json({ error });
  const id = await createUser(`${randomUUID()}@eval.local`, randomUUID(), profile);
  res.json({ token: await newToken(id) });
});

auth.get('/me', requireUser, (req, res) => res.json(req.user));
