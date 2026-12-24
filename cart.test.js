// Cart safety tests. They make temporary users in your database and delete them after
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, query, close } from './db.js';
import { restaurants, dishes, isSafe } from './search.js';
import { viewCart, addItem, setQuantity, removeItem } from './cart.js';

const users = [];
async function makeUser(diet, allergens) {
  const { rows } = await query(`INSERT INTO users (email, password_hash, city, address, diet, allergens, budget)
    VALUES ($1, 'x', 'Pune', 'test', $2, $3, 500) RETURNING id, city, diet, allergens, budget`,
    [`${Date.now()}-${users.length}@cart.test`, diet, allergens]);
  users.push(rows[0].id);
  return rows[0];
}
before(setup);
after(async () => {
  await query('DELETE FROM users WHERE id = ANY($1)', [users]);
  await close();
});

const open = restaurants.filter((r) => r.city === 'Pune' && r.is_open);
const menu = (r) => dishes.filter((d) => d.restaurant_id === r.id);
const pick = (user, r = open[0]) => menu(r).find((d) => isSafe(d, user));
const add = (user, dish, more) =>
  addItem(user, { restaurantId: dish.restaurant_id, dishId: dish.id, ...more });
const code = (c) => ({ code: c });

test('allergen dish is rejected', async () => {
  const user = await makeUser('nonveg', ['dairy']);
  const bad = dishes.find((d) => d.restaurant_id === open[0].id && d.allergens.includes('dairy'));
  await assert.rejects(add(user, bad), code('UNSAFE'));
});

test('wrong diet is rejected', async () => {
  const user = await makeUser('veg', []);
  const meat = dishes.find((d) => d.veg_type === 'nonveg' && open.some((r) => r.id === d.restaurant_id));
  await assert.rejects(add(user, meat), code('UNSAFE'));
});

test('closed restaurant is rejected', async () => {
  const closed = restaurants.find((r) => !r.is_open);
  const user = { ...(await makeUser('nonveg', [])), city: closed.city };
  await assert.rejects(add(user, menu(closed)[0]), code('CLOSED'));
});

test('another city is rejected', async () => {
  const user = await makeUser('nonveg', []);
  const far = restaurants.find((r) => r.city !== 'Pune' && r.is_open);
  await assert.rejects(add(user, menu(far)[0]), code('WRONG_CITY'));
});

test('quantity stays from 1 to 20', async () => {
  const user = await makeUser('nonveg', []);
  const dish = pick(user);
  await assert.rejects(add(user, dish, { quantity: 0 }), code('BAD_QUANTITY'));
  await add(user, dish, { quantity: 20 });
  await assert.rejects(add(user, dish), code('BAD_QUANTITY'));
});

test('a cart can hold two restaurants, and replace starts again', async () => {
  const user = await makeUser('nonveg', []);
  await add(user, pick(user, open[0]));
  const other = pick(user, open[1]);
  const both = await add(user, other);
  assert.equal(both.items.length, 2);
  assert.equal(both.restaurants.length, 2);
  const cart = await add(user, other, { replace: true, quantity: 1 });
  assert.deepEqual(cart.items.map((i) => i.dishId), [other.id]);
  assert.equal(cart.subtotal, other.price);
});

test("another user's cart is not reachable", async () => {
  const a = await makeUser('nonveg', []);
  const b = await makeUser('nonveg', []);
  const dish = pick(a);
  await add(a, dish);
  assert.equal((await viewCart(b)).items.length, 0);
  await assert.rejects(setQuantity(b, dish.id, 5), code('NOT_IN_CART'));
  await assert.rejects(removeItem(b, dish.id), code('NOT_IN_CART'));
  assert.equal((await viewCart(a)).items[0].quantity, 1);
});
