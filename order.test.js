// Order preview tests, with temporary users that are deleted after
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, query, close } from './db.js';
import { restaurants, dishes } from './search.js';
import { addItem } from './cart.js';
import { addAddress, removeAddress } from './address.js';
import { previewOrder, placeOrder, trackOrder, cancelOrder, deliverOrder, statusAt } from './order.js';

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
  assert.equal(second.subtotal, dish.price * 2);
  assert.equal(second.total, second.subtotal + 49 + Math.round(second.subtotal * 0.05) + 9);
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
  assert.equal(bill.needsExtraConfirmation, bill.total > 2000);
  if (bill.needsExtraConfirmation)
    await assert.rejects(placeOrder(user, { confirmationId: bill.confirmationId }), { code: 'CONFIRM_LARGE' });
});

test('order needs your own valid id, and it works only once', async () => {
  const user = await makeUser();
  const other = await makeUser();
  await fill(user, 1);
  const { confirmationId } = await previewOrder(user);
  const bad = { code: 'BAD_CONFIRMATION' };
  await assert.rejects(placeOrder(user, {}), bad);
  await assert.rejects(placeOrder(other, { confirmationId }), bad);
  assert.equal((await placeOrder(user, { confirmationId })).status, 'PLACED');
  await assert.rejects(placeOrder(user, { confirmationId }), bad);
});

test('expired id or changed cart is rejected', async () => {
  const user = await makeUser();
  await fill(user, 1);
  const first = await previewOrder(user);
  await fill(user, 1);
  await assert.rejects(placeOrder(user, { confirmationId: first.confirmationId }), { code: 'BILL_CHANGED' });
  const second = await previewOrder(user);
  await query(`UPDATE previews SET expires_at = now() - interval '1 second' WHERE user_id = $1`, [user.id]);
  await assert.rejects(placeOrder(user, { confirmationId: second.confirmationId }), { code: 'BAD_CONFIRMATION' });
});

test('status moves with time', () => {
  assert.deepEqual([0, 30, 60, 150, 240].map(statusAt),
    ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
});

test('only the owner can cancel or close, and only while the order is open', async () => {
  const user = await makeUser();
  const other = await makeUser();
  const order = async () => {
    await fill(user, 1);
    return placeOrder(user, { confirmationId: (await previewOrder(user)).confirmationId });
  };
  const first = await order();
  await assert.rejects(trackOrder(other, first.orderId), { code: 'NOT_FOUND' });
  await assert.rejects(cancelOrder(other, first.orderId), { code: 'NOT_FOUND' });
  assert.equal((await cancelOrder(user, first.orderId)).status, 'CANCELLED');
  const late = await order();
  await query(`UPDATE orders SET created_at = now() - interval '2 minutes' WHERE id = $1`, [late.orderId]);
  assert.equal((await cancelOrder(user, late.orderId)).status, 'CANCELLED'); // still open while it is being prepared
  const old = await order();
  await query(`UPDATE orders SET created_at = now() - interval '10 minutes' WHERE id = $1`, [old.orderId]);
  await assert.rejects(cancelOrder(user, old.orderId), { code: 'CANNOT_CANCEL' });
  const done = await order();
  await assert.rejects(deliverOrder(other, done.orderId), { code: 'NOT_FOUND' });
  assert.equal((await deliverOrder(user, done.orderId)).status, 'DELIVERED');
  assert.equal((await trackOrder(user, done.orderId)).status, 'DELIVERED');
  await assert.rejects(cancelOrder(user, done.orderId), { code: 'CANNOT_CANCEL' });
});

test("another user's address cannot be used", async () => {
  const user = await makeUser();
  const other = await makeUser();
  const { others } = await addAddress(user, 'Flat 2, Test Road');
  await fill(other, 1);
  await assert.rejects(previewOrder(other, { addressId: others[0].id }), { code: 'BAD_ADDRESS' });
  await assert.rejects(removeAddress(other, others[0].id), { code: 'NOT_FOUND' });
  await fill(user, 1);
  assert.equal((await previewOrder(user, { addressId: others[0].id })).address, 'Flat 2, Test Road');
});

test('two restaurants: one bill, with delivery charged for each', async () => {
  const user = await makeUser();
  const second = restaurants.filter((r) => r.city === 'Pune' && r.is_open)[1];
  await fill(user, 1);
  await addItem(user, { restaurantId: second.id, dishId: dishes.find((d) => d.restaurant_id === second.id).id });
  const bill = await previewOrder(user);
  assert.equal(bill.deliveryFee, 98);
  assert.equal(bill.total, bill.subtotal + 98 + Math.round(bill.subtotal * 0.05) + 18);
  assert.equal((await placeOrder(user, { confirmationId: bill.confirmationId })).restaurants.length, 2);
});
