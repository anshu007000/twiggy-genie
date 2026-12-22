// Order preview tests, with temporary users that are deleted after
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, query, close } from './db.js';
import { restaurants, dishes } from './search.js';
import { addItem } from './cart.js';
import { previewOrder } from './order.js';

const users = [];
async function makeUser() {
  const { rows } = await query(`INSERT INTO users (email, password_hash, city, address, diet, allergens, budget)
    VALUES ($1, 'x', 'Pune', 'test', 'nonveg', '{}', 500) RETURNING id, city, address, diet, allergens, budget`,
    [`${Date.now()}-${users.length}@order.test`]);
  users.push(rows[0].id);
  return rows[0];
}
before(setup);
after(async () => {
  await query('DELETE FROM users WHERE id = ANY($1)', [users]);
  await close();
});

const shop = restaurants.find((r) => r.city === 'Pune' && r.is_open);
const dish = dishes.find((d) => d.restaurant_id === shop.id);
const fill = (user, quantity) => addItem(user, { restaurantId: shop.id, dishId: dish.id, quantity });
const saved = (user) => query('SELECT * FROM previews WHERE user_id = $1', [user.id]);

test('empty cart cannot be previewed', async () => {
  await assert.rejects(previewOrder(await makeUser()), { code: 'EMPTY_CART' });
});

test('preview saves a confirmation id that expires', async () => {
  const user = await makeUser();
  await fill(user, 2);
  const first = await previewOrder(user);
  const second = await previewOrder(user);
  const { rows } = await saved(user);
  assert.equal(rows.length, 1); // the old id is gone
  assert.equal(rows[0].id, second.confirmationId);
  assert.notEqual(first.confirmationId, second.confirmationId);
  assert.ok(rows[0].expires_at > new Date());
  assert.equal(second.total, dish.price * 2);
});

test('unsafe cart cannot be previewed after the profile changes', async () => {
  const user = await makeUser();
  await fill(user, 1);
  await assert.rejects(previewOrder({ ...user, diet: 'unknown' }), { code: 'CANNOT_ORDER' });
});

test('bill above 2000 asks for extra confirmation', async () => {
  const user = await makeUser();
  await fill(user, 20);
  const bill = await previewOrder(user);
  assert.equal(bill.needsExtraConfirmation, dish.price * 20 > 2000);
});
