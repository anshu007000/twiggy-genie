// Saved addresses. Every query includes the user id, so nobody sees another's
import { query, transaction } from './db.js';
import { CartError } from './cart.js';

export async function listAddresses(user) {
  const { rows } = await query('SELECT id, text FROM addresses WHERE user_id = $1 AND city = $2 ORDER BY id',
    [user.id, user.city]);
  return { city: user.city, default: user.address, others: rows };
}

export async function addAddress(user, value) {
  const text = String(value ?? '').trim();
  if (text.length < 5 || text.length > 200)
    throw new CartError(400, 'BAD_ADDRESS', 'Address needs 5 to 200 characters');
  // the very first address becomes the default
  if (!user.address) {
    await query('UPDATE users SET address = $1 WHERE id = $2', [text, user.id]);
    return listAddresses({ ...user, address: text });
  }
  await transaction(user.id, async (db) => {
    const { rows } = await db.query('SELECT count(*)::int AS n FROM addresses WHERE user_id = $1', [user.id]);
    if (rows[0].n >= 5) throw new CartError(400, 'TOO_MANY', 'You can save up to 5 extra addresses');
    await db.query('INSERT INTO addresses (user_id, city, text) VALUES ($1, $2, $3)', [user.id, user.city, text]);
  });
  return listAddresses(user);
}

const missing = () => new CartError(404, 'NOT_FOUND', 'Address not found');

export async function removeAddress(user, id) {
  const done = await query('DELETE FROM addresses WHERE id = $1 AND user_id = $2', [Number(id) || 0, user.id]);
  if (!done.rowCount) throw missing();
  return listAddresses(user);
}

// The chosen one becomes default, and the old default is kept in the list
export async function makeDefault(user, id) {
  const text = await transaction(user.id, async (db) => {
    const { rows } = await db.query(
      'DELETE FROM addresses WHERE id = $1 AND user_id = $2 AND city = $3 RETURNING text',
      [Number(id) || 0, user.id, user.city]);
    if (!rows[0]) throw missing();
    if (user.address)
      await db.query('INSERT INTO addresses (user_id, city, text) VALUES ($1, $2, $3)', [user.id, user.city, user.address]);
    await db.query('UPDATE users SET address = $1 WHERE id = $2', [rows[0].text, user.id]);
    return rows[0].text;
  });
  return listAddresses({ ...user, address: text });
}
