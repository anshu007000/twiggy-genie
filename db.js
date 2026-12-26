import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL?.replace(/sslmode=(require|prefer|verify-ca)\b/, 'sslmode=verify-full') });

export const query = (sql, params) => pool.query(sql, params);
export const close = () => pool.end();

// All steps succeed together or none do. The lock makes one user's
// cart changes wait in line, so two fast clicks cannot mix restaurants
export async function transaction(userId, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock($1)', [userId]);
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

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
  -- Tastes the user likes. Only a hint for suggestions, never a safety rule
  ALTER TABLE users ADD COLUMN IF NOT EXISTS likes TEXT[] NOT NULL DEFAULT '{}';
  ALTER TABLE users ADD COLUMN IF NOT EXISTS verified BOOLEAN NOT NULL DEFAULT false;
  -- Genie's memory: on unless the user switches it off
  ALTER TABLE users ADD COLUMN IF NOT EXISTS memory_on BOOLEAN NOT NULL DEFAULT true;
  CREATE TABLE IF NOT EXISTS memories (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,
    value TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (user_id, kind, value)
  );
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
  -- One cart per user. restaurant_id is the first shop; each dish knows its own shop
  CREATE TABLE IF NOT EXISTS carts (
    user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    restaurant_id TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  -- No price here: it is always read from the dataset on the server
  CREATE TABLE IF NOT EXISTS cart_items (
    user_id INTEGER NOT NULL REFERENCES carts(user_id) ON DELETE CASCADE,
    dish_id TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
    PRIMARY KEY (user_id, dish_id)
  );
  -- A bill the user has seen. place_order will only accept one that is still valid
  CREATE TABLE IF NOT EXISTS previews (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    snapshot JSONB NOT NULL,
    expires_at TIMESTAMPTZ NOT NULL
  );
  CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    bill JSONB NOT NULL,
    payment_method TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'PLACED',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  -- Genie chats. One open chat per user survives a refresh; saved ones are kept as history
  CREATE TABLE IF NOT EXISTS chats (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    data JSONB NOT NULL,
    saved BOOLEAN NOT NULL DEFAULT false,
    active BOOLEAN NOT NULL DEFAULT true,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS one_open_chat ON chats (user_id) WHERE active;
  -- Extra addresses. The default one stays in users.address
  CREATE TABLE IF NOT EXISTS addresses (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    city TEXT NOT NULL,
    text TEXT NOT NULL
  );
  -- Group orders. One group per owner; the owner's own food stays in cart_items
  CREATE TABLE IF NOT EXISTS food_groups (
    id SERIAL PRIMARY KEY,
    owner_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    code TEXT NOT NULL UNIQUE,
    max_friends INTEGER NOT NULL CHECK (max_friends BETWEEN 1 AND 10),
    delivery TEXT NOT NULL,
    budget_type TEXT NOT NULL,
    budget INTEGER,
    owner_budget INTEGER,
    expires_at TIMESTAMPTZ NOT NULL
  );
  -- A person can be a friend in one group at a time
  CREATE TABLE IF NOT EXISTS group_members (
    group_id INTEGER NOT NULL REFERENCES food_groups(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    budget INTEGER,
    joined_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (group_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS group_items (
    user_id INTEGER NOT NULL REFERENCES group_members(user_id) ON DELETE CASCADE,
    dish_id TEXT NOT NULL,
    quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 20),
    PRIMARY KEY (user_id, dish_id)
  );
`);
