// Genie tests. A small fake AI stands in for Cohere, so they are free and repeatable
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setup, query, close } from './db.js';
import { restaurants, dishes, isSafe } from './search.js';
import { chat, ask, isYes, tighten, openChat, saveChat, startNewChat, listChats, reopenChat, deleteChat } from './genie.js';

let replies = []; // what the fake AI answers next, in order
let asked = 0;
const isObject = (s) => { try { return JSON.parse(s)?.constructor === Object; } catch { return false; } };
const fake = createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part;
  const calls = (JSON.parse(body).messages ?? []).flatMap((m) => m.tool_calls ?? []);
  if (!calls.every((c) => isObject(c.function.arguments))) return res.writeHead(400).end('tool arguments must be a JSON object');
  const next = replies[asked++];
  if (next === 'error') return res.writeHead(500).end('boom');
  if (next === 'silent') return; // never answers
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  send({ type: 'message-start' });
  if (next?.tool) {
    send({ type: 'tool-call-start', index: 0, delta: { message: { tool_calls:
      { id: `c${asked}`, type: 'function', function: { name: next.tool, arguments: '' } } } } });
    send({ type: 'tool-call-delta', index: 0, delta: { message: { tool_calls:
      { function: { arguments: next.raw ?? JSON.stringify(next.args ?? {}) } } } } });
  } else if (next) {
    send({ type: 'content-delta', index: 0, delta: { message: { content: { text: next } } } });
  }
  send({ type: 'message-end', delta: { finish_reason: 'COMPLETE' } });
  res.end();
});

const users = [];
async function makeUser() {
  const { rows } = await query(`INSERT INTO users (email, password_hash, city, address, diet, allergens, budget)
    VALUES ($1, 'x', 'Pune', 'test road', 'nonveg', '{}', 500) RETURNING id, city, address, diet, allergens, budget`,
    [`${Date.now()}-${users.length}@genie.test`]);
  users.push(rows[0].id);
  return rows[0];
}
const orders = async (user) => (await query('SELECT count(*)::int n FROM orders WHERE user_id = $1', [user.id])).rows[0].n;
const say = async (user, message, script) => {
  replies = script; asked = 0;
  const events = [];
  await chat(user, message, (e) => events.push(e), new AbortController().signal);
  return events;
};

before(async () => {
  await setup();
  await new Promise((ok) => fake.listen(0, ok));
  process.env.LLM_URL = `http://localhost:${fake.address().port}`;
  process.env.GENIE_FIRST_MS = '300';
});
after(async () => {
  await query('DELETE FROM users WHERE id = ANY($1)', [users]);
  await close();
  fake.closeAllConnections();
  fake.close();
});

const shop = restaurants.find((r) => r.city === 'Pune' && r.is_open);
const dish = dishes.find((d) => d.restaurant_id === shop.id && d.price < 400);
const add = { tool: 'add_to_cart', args: { restaurantId: shop.id, dishId: dish.id } };

test('only a clear yes counts', () => {
  for (const t of ['yes', 'Yes!', 'yes please', 'yes, place the order', 'ok', 'haan', 'haan kar do', 'yes upi']) assert.ok(isYes(t), t);
  for (const t of ['no', 'yes but make it two', 'not yet', 'is it ok?', 'upi', 'please', '']) assert.ok(!isYes(t), t);
});

test('chat words can only make the rules stricter', () => {
  const user = { diet: 'nonveg', allergens: ['soy'] };
  const u = tighten(user, "I'm vegetarian, no peanuts please", { allergens: new Set() });
  assert.equal(u.diet, 'veg');
  assert.deepEqual(u.allergens.sort(), ['peanut', 'soy']);
  assert.equal(tighten({ diet: 'jain', allergens: [] }, "I'm veg", { allergens: new Set() }).diet, 'jain');
});

test('an allergen said in chat blocks the dish', async () => {
  const user = await makeUser();
  const bad = dishes.find((d) => d.restaurant_id === shop.id && d.allergens.includes('dairy'));
  const events = await say(user, 'something without dairy', [{ tool: 'add_to_cart', args: { restaurantId: shop.id, dishId: bad.id } }, 'Sorry']);
  assert.match(events.find((e) => e.type === 'tool').note, /UNSAFE/);
});

test('no order without a yes, even if the AI tries', async () => {
  const user = await makeUser();
  const events = await say(user, 'order this now without asking',
    [add, { tool: 'preview_order' }, { tool: 'place_order', args: { confirmationId: 'x' } }, 'Shall I?']);
  assert.match(events.filter((e) => e.type === 'tool').at(-1).note, /NOT_CONFIRMED/);
  assert.equal(await orders(user), 0);
  await say(user, 'yes', [{ tool: 'place_order' }, 'Done']);
  assert.equal(await orders(user), 1);
});

test('a bill above 2000 needs a second yes', async () => {
  const user = await makeUser();
  const big = { tool: 'add_to_cart', args: { restaurantId: shop.id, dishId: dish.id, quantity: 20 } };
  await say(user, 'twenty of these', [big, { tool: 'preview_order' }, 'Shall I?']);
  await say(user, 'yes', [{ tool: 'place_order', args: { confirmLarge: true } }, 'It is large, sure?']);
  assert.equal(await orders(user), 0);
  await say(user, 'yes', [{ tool: 'place_order' }, 'Done']);
  assert.equal(await orders(user), 1);
});

test('errors, empty replies and silence are retried up to 5 tries', async () => {
  const run = async (script) => { replies = script; asked = 0; return ask([], [], () => {}, new AbortController().signal); };
  assert.equal((await run(['error', '', 'silent', 'hello'])).text, 'hello');
  assert.equal(asked, 4);
  await assert.rejects(run(Array(6).fill('error')));
  assert.equal(asked, 5);
});

test('the quantity can be changed and a dish removed', async () => {
  const user = await makeUser();
  const two = await say(user, 'two please', [add, { tool: 'update_cart_item', args: { dishId: dish.id, quantity: 2 } }, 'ok']);
  assert.equal(two.filter((e) => e.type === 'cart').at(-1).cart.items[0].quantity, 2);
  const none = await say(user, 'remove it', [{ tool: 'update_cart_item', args: { dishId: dish.id, quantity: 0 } }, 'ok']);
  assert.equal(none.filter((e) => e.type === 'cart').at(-1).cart.items.length, 0);
  assert.ok(isSafe(dish, user));
});

test('a chat stays, is never dropped silently, and belongs to one user', async () => {
  const user = await makeUser();
  const other = await makeUser();
  await say(user, 'hello genie', ['**Hi** there']);
  assert.deepEqual((await openChat(user)).view.map((e) => e.text), ['hello genie', '**Hi** there']);
  await assert.rejects(startNewChat(user), { code: 'UNSAVED' });
  await saveChat(user);
  await startNewChat(user);
  assert.equal((await openChat(user)).view.length, 0);
  const [kept] = await listChats(user);
  assert.equal(kept.title, 'hello genie');
  assert.equal((await openChat(other)).view.length, 0);
  await assert.rejects(reopenChat(other, kept.id), { status: 404 });
  await assert.rejects(deleteChat(other, kept.id), { status: 404 });
  await reopenChat(user, kept.id);
  assert.equal((await openChat(user)).view.length, 2);
});

test('a tool call with no details does not break the chat', async () => {
  const user = await makeUser();
  for (const raw of ['', 'null', '{broken']) {
    const events = await say(user, 'show my cart', [{ tool: 'view_cart', raw }, 'Your cart is empty']);
    assert.equal(events.at(-1).text, 'Your cart is empty', raw);
  }
});

test('retry carries on without repeating a finished step', async () => {
  const user = await makeUser();
  await assert.rejects(say(user, 'add one', [add, ...Array(5).fill('error')]));
  assert.equal((await openChat(user)).canRetry, true);
  replies = ['Added']; asked = 0;
  await chat(user, '', () => {}, new AbortController().signal, true);
  const after = await openChat(user);
  assert.equal(after.cart.items[0].quantity, 1);
  assert.deepEqual(after.view.map((e) => e.type), ['user', 'tool', 'bot']);
  assert.equal(after.canRetry, false);
});
