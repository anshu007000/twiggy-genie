// Memory tests: only important things are kept, they make Genie safer, and the user is in control
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setup, query, close } from './db.js';
import { factsIn, getMemory, remember, setMemory, usualOf } from './memory.js';
import { chat, openChat, saidAmount } from './genie.js';

const WORDS = { peanut: 'peanuts?', dairy: 'dairy|milk', tree_nut: 'tree[ _-]?nuts?|cashews?' };
const found = (text) => factsIn(text, WORDS).facts.map((f) => `${f.kind}:${f.value}`).join(' ');

let replies = [];
const prompts = [];
const fake = createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part;
  prompts.push(JSON.parse(body).messages?.[0]?.content ?? '');
  const next = replies.shift() ?? 'Okay.';
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  send({ type: 'message-start' });
  send({ type: 'content-delta', index: 0, delta: { message: { content: { text: next } } } });
  send({ type: 'message-end', delta: { finish_reason: 'COMPLETE' } });
  res.end();
});

const users = [];
async function makeUser() {
  const { rows } = await query(`INSERT INTO users (email, password_hash, city, address, diet, allergens, budget)
    VALUES ($1, 'x', 'Pune', 'test road', 'nonveg', '{}', 800) RETURNING id, city, address, diet, allergens, budget`,
    [`${Date.now()}-${users.length}@memory.test`]);
  users.push(rows[0].id);
  return rows[0];
}
const say = async (user, message) => {
  const events = [];
  await chat(user, message, (e) => events.push(e), new AbortController().signal);
  return events;
};
const textOf = (events) => events.filter((e) => e.type === 'text').map((e) => e.text).join('');

before(async () => {
  await new Promise((resolve) => fake.listen(0, resolve));
  Object.assign(process.env, { LLM_URL: `http://localhost:${fake.address().port}`, LLM_API_KEY: 'fake', VAAYA_API_KEY: '', VAAYA_API_KEY_2: '' });
  await setup();
});
after(async () => {
  await query('DELETE FROM users WHERE id = ANY($1)', [users]);
  fake.close();
  await close();
});

test('only important things said about yourself are picked up', () => {
  assert.equal(found('I love spicy food'), 'like:spicy');
  assert.equal(found('mujhe onion pasand nahi'), 'dislike:onion');
  assert.equal(found('I prefer less spicy'), 'dislike:spicy');
  assert.equal(found('I am allergic to peanuts'), 'allergy:peanut');
  assert.equal(found('main jain hoon'), 'diet:jain');
  for (const chatter of ['something spicy under 300', 'I like the second one', 'I like cash', 'do I like spicy?', 'i am veg today', 'add it'])
    assert.equal(found(chatter), '', chatter);
});

test('it is on by default, saves from chat, and a new chat still follows it', async () => {
  const user = await makeUser();
  assert.equal((await getMemory(user.id)).on, true);
  const events = await say(user, 'I am allergic to peanuts');
  assert.ok(events.some((e) => e.type === 'memory' && /peanut/.test(e.text)));
  assert.match(textOf(events), /remember/i);
  await query('DELETE FROM chats WHERE user_id = $1', [user.id]);
  replies = ['Sure.'];
  prompts.length = 0;
  await say(user, 'surprise me with a good dinner idea please');
  assert.match(prompts[0], /REMEMBERED.*allergic to peanut/);
});

test('the user can see it, switch it off and clear it', async () => {
  const user = await makeUser();
  await say(user, 'I love spicy food');
  assert.match(textOf(await say(user, 'what do you remember about me?')), /likes spicy/);
  await say(user, 'forget that I like spicy');
  assert.equal((await getMemory(user.id)).items.length, 0);
  await say(user, 'turn off memory');
  assert.equal((await getMemory(user.id)).on, false);
  replies = ['Noted.'];
  await say(user, 'I love spicy food');
  assert.equal((await getMemory(user.id)).items.length, 0, 'nothing is saved while off');
  await setMemory(user.id, true);
  await remember(user.id, [{ kind: 'like', value: 'spicy' }]);
  await remember(user.id, [{ kind: 'dislike', value: 'spicy' }]);
  assert.deepEqual((await getMemory(user.id)).items.map((i) => i.kind), ['dislike'], 'the newest taste wins');
  await say(user, 'forget everything');
  assert.equal((await getMemory(user.id)).items.length, 0);
});

test('the usual is the dish ordered twice, and can be asked for', async () => {
  const item = { dishId: 1, name: 'Dosa', price: 90, restaurantId: 1, restaurant: 'A' };
  const order = { status: 'DELIVERED', items: [item] };
  assert.equal(usualOf([order], 1), null);
  assert.equal(usualOf([order, order], 1).dish, 'Dosa');
  assert.equal(usualOf([order, { ...order, status: 'CANCELLED' }], 1), null);
  const user = await makeUser();
  assert.match(textOf(await say(user, 'order my usual')), /do not know your usual/);
  for (let n = 0; n < 2; n++) {
    replies = [];
    await say(user, 'add masala dosa');
    await say(user, 'yes add it').catch(() => {});
    await say(user, 'place the order');
    await say(user, 'yes');
  }
  const usual = usualOf((await (await import('./order.js')).listOrders(user)), user.id);
  assert.match(usual.dish, /Dosa/);
  const events = await say(user, 'order my usual');
  assert.ok(events.some((e) => e.type === 'bill'), 'shows the bill and waits for yes');
  assert.match((await openChat(user)).suggest.cards[0].dish, /Dosa/);
  assert.equal(saidAmount('order my usual'), null);
});
