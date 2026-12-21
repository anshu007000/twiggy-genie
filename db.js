import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });

export const query = (sql, params) => pool.query(sql, params);

// Creates or upgrades the tables when the app starts
export const setup = () => query(`
  CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    city TEXT NOT NULL,
    address TEXT NOT NULL,
    diet TEXT NOT NULL,
    allergens TEXT[] NOT NULL,
    budget INTEGER NOT NULL
  );
  ALTER TABLE users ADD COLUMN IF NOT EXISTS name TEXT;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS phone TEXT UNIQUE;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT UNIQUE;
  ALTER TABLE users ADD COLUMN IF NOT EXISTS verified BOOLEAN NOT NULL DEFAULT false;
  CREATE TABLE IF NOT EXISTS tokens (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    expires_at TIMESTAMPTZ NOT NULL
  );
  CREATE TABLE IF NOT EXISTS codes (
    ticket TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    expires_at TIMESTAMPTZ NOT NULL
  );
  ALTER TABLE codes ADD COLUMN IF NOT EXISTS purpose TEXT NOT NULL DEFAULT 'login';
`);
