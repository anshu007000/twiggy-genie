import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { setup, query, close } from './db.js';
import { restaurants, dishes } from './search.js';
import { viewCart, addItem, setQuantity, removeItem, clearCart } from './cart.js';
import { previewOrder, placeOrder, listOrders, trackOrder, cancelOrder } from './order.js';
import { createGroup, updateGroup, setLimit, removeMember, leaveGroup, invite, joinGroup } from './group.js';

const users = [];
async function makeUser({ diet = 'nonveg', allergens = [], city = 'Pune', address = `home ${users.length}`, budget = 0, name = `P${users.length}` } = {}) {
  const { rows } = await query(`INSERT INTO users (email, password_hash, city, address, diet, allergens, budget, name)
    VALUES ($1, 'x', $2, $3, $4, $5, $6, $7) RETURNING id, name, email, city, address, diet, allergens, budget`,
    [`${Date.now()}-${users.length}@group.test`, city, address, diet, allergens, budget, name]);
  users.push(rows[0].id);
  return rows[0];
}
before(setup);
after(async () => {
  await query('DELETE FROM users WHERE id = ANY($1)', [users]);
  await close();
});

const open = restaurants.filter((r) => r.city === 'Pune' && r.is_open);
const menu = dishes.filter((d) => d.restaurant_id === open[0].id);
const cheap = [...menu].sort((a, b) => a.price - b.price)[0];
const second = menu.find((d) => d !== cheap && d.price < 300);
const item = (d, more) => ({ restaurantId: d.restaurant_id, dishId: d.id, ...more });
const form = (more) => ({ maxFriends: 2, delivery: 'owner', budgetType: 'none', ...more });
const group = async (owner, more) => (await createGroup(owner, form(more))).group.code;

test('a friend joins by link, both foods are in one cart, and only the owner orders', async () => {
  const owner = await makeUser({ name: 'Anshu' });
  const friend = await makeUser({ name: 'Riya' });
  await addItem(friend, item(second)); // her own cart, kept for later
  await addItem(owner, item(cheap));
  const code = await group(owner);
  assert.equal((await invite(friend, code.toLowerCase())).ownerName, 'Anshu');
  assert.equal((await joinGroup(friend, code)).items.length, 1);
  const cart = await addItem(friend, item(cheap, { quantity: 2 }));
  assert.equal(cart.items.length, 2);
  assert.equal(cart.canOrder, false);
  assert.equal(cart.group.code, undefined); // only the owner can pass the link on
  assert.equal(cart.group.people[1].allergens, undefined);
  assert.equal((await viewCart(owner)).subtotal, cheap.price * 3);
  await assert.rejects(previewOrder(friend), { code: 'NOT_OWNER' });
  await assert.rejects(removeItem(friend, cheap.id, owner.id), { code: 'NOT_YOURS' });
  await assert.rejects(addItem(friend, item(cheap, { memberId: owner.id })), { code: 'NOT_YOURS' });
  await clearCart(friend); // her own food only
  assert.equal((await viewCart(owner)).items.length, 1);
  await addItem(friend, item(cheap));

  const bill = await previewOrder(owner);
  assert.deepEqual(bill.people.map((p) => p.name), ['Anshu', 'Riya']);
  assert.equal(bill.drops, 1);
  const order = await placeOrder(owner, { confirmationId: bill.confirmationId });
  const seen = await trackOrder(friend, order.orderId);
  assert.equal(seen.shared, true);
  assert.equal(seen.canCancel, false);
  assert.equal(seen.address, null);
  assert.equal(seen.people[0].address, null); // the owner's address stays private
  assert.equal((await listOrders(friend)).length, 1);
  await assert.rejects(cancelOrder(friend, order.orderId), { code: 'NOT_OWNER' });
  assert.equal((await cancelOrder(owner, order.orderId)).status, 'CANCELLED');
  // the group is over and her own cart is back
  const back = await viewCart(friend);
  assert.equal(back.group, undefined);
  assert.deepEqual(back.items.map((i) => i.dishId), [second.id]);
});

test('bad links are refused: own, full, other city, already in a group, ended', async () => {
  const owner = await makeUser();
  const [a, b, far] = [await makeUser(), await makeUser(), await makeUser({ city: 'Delhi' })];
  const code = await group(owner, { maxFriends: 1 });
  await assert.rejects(invite(owner, code), { code: 'OWN_LINK' });
  await assert.rejects(invite(a, 'ZZZZZZZZ'), { code: 'NOT_FOUND' });
  await assert.rejects(joinGroup(far, code), { code: 'WRONG_CITY' });
  await joinGroup(a, code);
  await assert.rejects(joinGroup(a, code), { code: 'IN_GROUP' });
  await assert.rejects(joinGroup(b, code), { code: 'FULL' });
  await assert.rejects(createGroup(a, form()), { code: 'IN_GROUP' });
  await assert.rejects(createGroup(owner, form()), { code: 'IN_GROUP' });
  await assert.rejects(updateGroup(a, { maxFriends: 5 }), { code: 'NOT_OWNER' });
  await assert.rejects(createGroup(b, form({ maxFriends: 0 })), { code: 'BAD_COUNT' });
  await assert.rejects(createGroup(b, form({ budgetType: 'shared' })), { code: 'BAD_BUDGET' });
  await leaveGroup(owner);
  assert.equal((await viewCart(a)).group, undefined);
  await assert.rejects(joinGroup(b, code), { code: 'NOT_FOUND' });
});

test('allergies and diet are checked for the person who will eat', async () => {
  const nutty = dishes.find((d) => d.restaurant_id === open[0].id && d.allergens.length)
    ?? dishes.find((d) => open.some((r) => r.id === d.restaurant_id) && d.allergens.length);
  const allergic = nutty.allergens[0];
  const owner = await makeUser({ name: 'Anshu' });
  const friend = await makeUser({ name: 'Riya', allergens: [allergic] });
  await joinGroup(friend, await group(owner));
  await assert.rejects(addItem(owner, item(nutty, { memberId: friend.id })), { code: 'UNSAFE', message: /Riya/ });
  await assert.rejects(addItem(friend, item(nutty)), { code: 'UNSAFE' });
  // the owner may still eat it, with a note that it travels with the friend's food
  await addItem(owner, item(nutty));
  await addItem(friend, item(dishes.find((d) => open.some((r) => r.id === d.restaurant_id) && !d.allergens.includes(allergic))));
  assert.match((await viewCart(owner)).items.find((i) => i.dishId === nutty.id).note, /Riya/);
  // an allergy added after the food was picked blocks the order
  const picked = (await viewCart(owner)).items.find((i) => i.personId === friend.id);
  const later = dishes.find((d) => d.id === picked.dishId).allergens[0];
  if (later) {
    await query('UPDATE users SET allergens = $2 WHERE id = $1', [friend.id, [allergic, later]]);
    await assert.rejects(previewOrder(owner), { code: 'CANNOT_ORDER' });
  }
});

test("a friend's limit is strict, the owner only gets a warning and can change it", async () => {
  const owner = await makeUser();
  const [a, b] = [await makeUser(), await makeUser()];
  const code = await group(owner, { budgetType: 'each', budget: cheap.price, ownerBudget: 1 });
  await joinGroup(a, code);
  await addItem(a, item(cheap));
  await assert.rejects(addItem(a, item(cheap)), { code: 'OVER_LIMIT' });
  await assert.rejects(setQuantity(a, cheap.id, 2), { code: 'OVER_LIMIT' });
  const mine = await addItem(owner, item(cheap)); // over the owner's own Rs 1, still added
  assert.ok(mine.overBudgetBy > 0);
  const theirs = await addItem(owner, item(cheap, { memberId: a.id }));
  assert.equal(theirs.group.people[1].over, cheap.price);
  await assert.rejects(setLimit(a, a.id, 5000), { code: 'NOT_OWNER' });
  await setLimit(owner, a.id, cheap.price * 3);
  await addItem(a, item(cheap));

  await updateGroup(owner, { budgetType: 'shared', budget: cheap.price * 4 });
  await joinGroup(b, code);
  await addItem(b, item(cheap));
  await assert.rejects(addItem(b, item(cheap)), { code: 'OVER_LIMIT' }); // the two friends share it

  await updateGroup(owner, { budgetType: 'later' });
  await removeMember(owner, b.id);
  await joinGroup(b, code);
  await assert.rejects(addItem(b, item(cheap)), { code: 'NO_LIMIT_YET' });
  await setLimit(owner, b.id, 2000);
  assert.equal((await addItem(b, item(cheap))).group.left, 2000 - cheap.price);
});

test('food sent to two homes pays delivery twice, and a change after the bill needs a new bill', async () => {
  const owner = await makeUser();
  const friend = await makeUser();
  await joinGroup(friend, await group(owner, { delivery: 'each' }));
  await addItem(owner, item(cheap));
  await addItem(friend, item(cheap));
  const bill = await previewOrder(owner);
  assert.equal(bill.deliveryFee, 98);
  assert.equal((await viewCart(friend)).group.bill.total, bill.total);
  await addItem(friend, item(second));
  await assert.rejects(placeOrder(owner, { confirmationId: bill.confirmationId }), { code: 'BILL_CHANGED' });
  await updateGroup(owner, { delivery: 'owner' });
  assert.equal((await previewOrder(owner)).deliveryFee, 49);
});
