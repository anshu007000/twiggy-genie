import { viewCart } from './cart.js';
// Genie tests. A small fake AI stands in for Cohere, so they are free and repeatable
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { setup, query, close } from './db.js';
import { restaurants, dishes, isSafe, findRestaurants } from './search.js';
import { chat, ask, isYes, tighten, pickThree, saidAmount, noMatch, onlyLooking, openChat, fixSpelling, addCommand, askedLanguage, languageOf, orderCommand, repeatCommand, transcribe, romanize, saveChat, startNewChat, listChats, reopenChat, deleteChat, speak, suggestNow, dishCap, unsafeAsk, joinCode, wantsShare, wantsLeave, friendIn, shareCart } from './genie.js';

let replies = []; // what the fake AI answers next, in order
let asked = 0;
let models = [];
let heard = '';
const isObject = (s) => { try { return JSON.parse(s)?.constructor === Object; } catch { return false; } };
const fake = createServer(async (req, res) => {
  let body = '';
  for await (const part of req) body += part;
  if (req.url.endsWith('/audio/speech')) {
    spoken.push({ key: req.headers.authorization, ...JSON.parse(body) });
    if (req.headers.authorization === 'Bearer used-up') return res.writeHead(429).end('daily limit');
    return res.writeHead(200, { 'Content-Type': 'audio/mpeg' }).end('mp3');
  }
  if (req.url.endsWith('/audio/transcriptions')) {
    heard = body;
    if (body.includes('name="language"')) return res.writeHead(400).end('unknown field'); // the second try is plain
    return res.writeHead(200).end(JSON.stringify({ text: 'Add two biryani, please.' }));
  }
  models.push(JSON.parse(body).model);
  const calls = (JSON.parse(body).messages ?? []).flatMap((m) => m.tool_calls ?? []);
  if (!calls.every((c) => isObject(c.function.arguments))) return res.writeHead(400).end('tool arguments must be a JSON object');
  if (new Set(calls.map((c) => c.id)).size !== calls.length) return res.writeHead(400).end('messages[2].tool_calls[0]: duplicate tool ids');
  const next = replies[asked++];
  if (next === 'limit') return res.writeHead(429).end('daily limit');
  if (req.url.endsWith('/chat/completions')) {
    const sent = JSON.parse(body).messages;
    if (sent.some((m) => (m.role === 'tool' && typeof m.content !== 'string') || 'tool_plan' in m || 'thought' in m))
      return res.writeHead(400).end('messages in the wrong shape');
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const delta = next.tool ? { reasoning_content: 'thinking', tool_calls: [{ index: 0, id: '4',
      function: { name: next.tool, arguments: JSON.stringify(next.args ?? {}) } }] } : { content: next };
    res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason: null }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`);
    return res.end('data: [DONE]\n\n');
  }
  if (next === 'error') return res.writeHead(500).end('boom');
  if (next === 'silent') return; // never answers
  if (next === 'nothing') {
    res.writeHead(200);
    return res.end(`data: ${JSON.stringify({ type: 'message-end', delta: { finish_reason: 'ERROR', error_type: 'NO_TOOL_CALL_OR_RESPONSE_GENERATED' } })}\n\n`);
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  const send = (e) => res.write(`data: ${JSON.stringify(e)}\n\n`);
  send({ type: 'message-start' });
  if (next?.tool) {
    send({ type: 'tool-call-start', index: 0, delta: { message: { tool_calls:
      { id: '4', type: 'function', function: { name: next.tool, arguments: '' } } } } });
    send({ type: 'tool-call-delta', index: 0, delta: { message: { tool_calls:
      { function: { arguments: next.raw ?? JSON.stringify(next.args ?? {}) } } } } });
  } else if (next) {
    send({ type: 'content-delta', index: 0, delta: { message: { content: { text: next } } } });
  }
  send({ type: 'message-end', delta: { finish_reason: 'COMPLETE' } });
  res.end();
});

const users = [];
let spoken = [];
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
  await chat(user, message, (e) => e.type !== 'lang' && events.push(e), new AbortController().signal); // 'lang' only moves the switch
  return events;
};

before(async () => {
  delete process.env.VAAYA_API_KEY; // tests never call a real AI, even with a .env file
  delete process.env.VAAYA_API_KEY_2;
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
  const events = await say(user, 'add something without dairy', [{ tool: 'add_to_cart', args: { restaurantId: shop.id, dishId: bad.id } }, 'Sorry']);
  assert.match(events.find((e) => e.type === 'tool').note, /UNSAFE/);
});

test('no order without a yes, even if the AI tries', async () => {
  const user = await makeUser();
  const events = await say(user, 'order this now without asking', [add, { tool: 'place_order', args: { confirmationId: 'x' } }, 'Shall I?']);
  assert.match(events.filter((e) => e.type === 'tool').at(-1).note, /NOT_CONFIRMED/);
  assert.equal(await orders(user), 0);
  const bill = await say(user, 'show the bill', [{ tool: 'preview_order' }]);
  assert.match(bill.at(-1).text, /Shall I place the order/);
  await say(user, 'yes', []);
  assert.equal(asked, 0);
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

test('after a finished step, a failing model still gives an answer and repeats nothing', async () => {
  const user = await makeUser();
  const events = await say(user, 'add one', [add, ...Array(5).fill('error')]);
  assert.match(events.at(-1).text, /Added to your cart/);
  const after = await openChat(user);
  assert.equal(after.cart.items[0].quantity, 1);
  assert.equal(after.canRetry, false);
});

test('retry after a failed reply does the work once', async () => {
  const user = await makeUser();
  await assert.rejects(say(user, 'add one', Array(5).fill('error')));
  assert.equal((await openChat(user)).canRetry, true);
  replies = [add, 'Added']; asked = 0;
  await chat(user, '', () => {}, new AbortController().signal, true);
  const after = await openChat(user);
  assert.equal(after.cart.items[0].quantity, 1);
  assert.deepEqual(after.view.map((e) => e.type), ['user', 'tool', 'bot']);
});

test('the three suggestions: top rated, cheapest and best value', () => {
  const list = [{ n: 'a', price: 289, rating: 4.5 }, { n: 'b', price: 239, rating: 4.4 }, { n: 'c', price: 120, rating: 3.6 }, { n: 'd', price: 300, rating: 4.0 }];
  const p = pickThree(list);
  assert.deepEqual([p.best_rated.n, p.cheapest.n, p.best_value.n], ['a', 'c', 'b']);
});

test('a search fills the dish board with safe dishes, and it survives a refresh', async () => {
  const user = await makeUser();
  const events = await say(user, 'something spicy under 300, no peanuts',
    [{ tool: 'search_restaurants', args: { minSpice: 3, maxPrice: 300 } }, 'Which one?']);
  const shown = events.find((e) => e.type === 'board').board.shops.flatMap((s) => s.dishes);
  assert.ok(shown.length && shown.every((d) => d.price <= 300 && d.spice_level >= 3));
  assert.ok(shown.every((d) => !dishes.find((x) => x.id === d.id).allergens.includes('peanut')));
  assert.ok(shown.some((d) => d.tags));
  assert.equal((await openChat(user)).board.shops.length > 0, true);
});

test('the amount said in chat is read, and minutes are not money', () => {
  for (const [text, n] of [['spicy under 300', 300], ['below Rs. 250 please', 250], ['300 ke andar kuch', 300], ['my budget is 1,200', 1200], ['500 rupees tak', 500]])
    assert.equal(saidAmount(text), n, text);
  for (const text of ['in under 30 minutes', 'within 120 min', 'make it 2', 'add the cheapest']) assert.equal(saidAmount(text), null, text);
});

test('asking above the saved budget uses the asked amount, suggests in range and warns once', async () => {
  const user = { ...(await makeUser()), budget: 200 };
  const search = { tool: 'search_restaurants', args: { maxPrice: 200 } };
  const events = await say(user, 'something under 300', [search, 'Which one?']);
  const shown = events.find((e) => e.type === 'board').board.shops.flatMap((s) => s.dishes);
  // 300 is the whole bill, so the dish price leaves room for delivery and GST
  const cap = dishCap(300);
  assert.ok(shown.length && shown.every((d) => d.price <= cap && d.price >= Math.ceil(cap * 2 / 3)), 'in range');
  assert.ok(!shown.some((d) => d.tags?.includes('💸 Cheapest')));
  assert.deepEqual(events.at(-1), { type: 'budget', amount: 300, budget: 200 });
  const cheap = await say(user, 'show cheaper ones', [search, 'ok']);
  assert.ok(cheap.find((e) => e.type === 'board').board.shops.flatMap((s) => s.dishes).some((d) => d.price < 200));
  assert.ok(!cheap.some((e) => e.type === 'budget'));
});

test('an empty search explains why, and a failing model still gets an answer', async () => {
  assert.match(noMatch({ diet: 'nonveg', allergens: ['egg'] }, 'any egg dish?'), /egg allergy/);
  const user = { ...(await makeUser()), allergens: ['egg'] };
  const events = await say(user, 'any egg dish?',
    [{ tool: 'search_restaurants', args: { dishQuery: 'egg curry zzz' } }, ...Array(5).fill('error')]);
  assert.match(events.at(-1).text, /egg allergy/);
  assert.equal((await openChat(user)).canRetry, false);
});

test('asking to see one dish near 300 shows one and does not add it', async () => {
  assert.equal(saidAmount('give me a dish exactly near 300rs'), 300);
  assert.ok(onlyLooking('give me a dish near 300'));
  for (const t of ['add the cheapest', 'order something spicy', 'put the nearest dish around 300 in my cart', 'yes'])
    assert.ok(!onlyLooking(t), t);
  const user = await makeUser();
  const events = await say(user, 'give me a dish near 300',
    [{ tool: 'search_restaurants' }, add, 'Shall I add it?']);
  const shown = events.find((e) => e.type === 'board').board.shops.flatMap((s) => s.dishes);
  assert.ok(shown.every((d) => d.price >= 255 && d.price <= 345));
  const tagged = shown.filter((d) => d.tags);
  assert.equal(tagged.length, 1);
  assert.equal(Math.abs(tagged[0].price - 300), Math.min(...shown.map((d) => Math.abs(d.price - 300))));
  assert.ok(!events.some((e) => e.name === 'add_to_cart'));
  assert.equal((await openChat(user)).cart.items.length, 0);
  await say(user, 'yes', [add, 'Added']);
  assert.equal((await openChat(user)).cart.items.length, 1);
});

test('clear my cart works without calling the AI', async () => {
  const user = await makeUser();
  await say(user, 'add one', [add, 'ok']);
  const events = await say(user, 'main cart clear kar do', []);
  assert.equal(asked, 0);
  assert.equal(events.find((e) => e.type === 'cart').cart.items.length, 0);
});

test('an empty AI reply after a finished step is not retried, and dashes are removed', async () => {
  const user = await makeUser();
  const events = await say(user, 'add one', [add, 'nothing']);
  assert.equal(asked, 2);
  assert.match(events.at(-1).text, /Added to your cart/);
  const next = await say(user, 'thanks', ['You are welcome \u2014 enjoy']);
  assert.equal(next.at(-1).text, 'You are welcome, enjoy');
});

test('a clear order with spelling mistakes needs no AI', async () => {
  assert.equal(fixSpelling('panner tokka salad'), 'paneer tikka salad');
  assert.deepEqual(addCommand('put 10 of panner tokka salad in cart'), { quantity: 10, name: 'panner tokka salad' });
  assert.deepEqual(addCommand('put 1 in cart then'), { quantity: 1, name: '' });
  for (const t of ['add something spicy', 'put the nearest dish around 300 in cart', 'show my cart']) assert.equal(addCommand(t), null, t);
  assert.equal(fixSpelling('cheapest dish under price 300'), 'cheapest dish under price'); // not "fish" or "rice"
  const user = await makeUser();
  user.city = 'Mumbai';
  const events = await say(user, 'put 2 panner tokka salad in cart', []);
  assert.equal(asked, 0);
  const [line] = events.find((e) => e.type === 'cart').cart.items;
  assert.match(line.name, /^Paneer Tikka Salad/);
  assert.equal(line.quantity, 2);
  assert.match(events.at(-1).text, /^Added/);
  // a dish the city does not have is said plainly, still without the AI
  user.city = 'Pune';
  const none = await say(user, 'put 1 panner tikka salad in cart', []);
  assert.equal(asked, 0);
  assert.match(none.at(-1).text, /no open shop in Pune/i);
});

test('"put 1 in cart then" adds the dish that was just suggested', async () => {
  const user = await makeUser();
  await say(user, 'show me something under 300', [{ tool: 'search_restaurants' }, 'Here are some']);
  const events = await say(user, 'put 1 in cart then', []);
  assert.equal(asked, 0);
  assert.equal(events.find((e) => e.type === 'cart').cart.items[0].quantity, 1);
});

test('when the model gives nothing, a backup model is tried, then the app searches itself', async () => {
  const user = await makeUser();
  models = [];
  const events = await say(user, 'something spicy under 300', Array(12).fill('nothing'));
  assert.ok(models.includes('command-a-03-2025'));
  assert.ok(events.some((e) => e.type === 'board'));
  assert.match(events.at(-1).text, /Which one/);
});

test('"add it" after two dishes were named asks which one', async () => {
  const user = await makeUser();
  const board = (await say(user, 'show me something under 300', [{ tool: 'search_restaurants' }, 'ok'])).find((e) => e.type === 'board').board;
  const [a, b] = [...new Set(board.shops.flatMap((s) => s.dishes.map((d) => d.name)))];
  await say(user, 'show me more', [`Try **${a}** or **${b}**`]);
  const events = await say(user, 'put 1 in cart', []);
  assert.equal(asked, 0);
  assert.match(events.at(-1).text, /which one/i);
});

test('orders written in Hinglish or with mistakes are understood', () => {
  const salad = { quantity: 10, name: 'paneer tikka salad combo' };
  assert.deepEqual(addCommand('10 paneer tikka salad(combo) add kar do cart main'), salad);
  assert.deepEqual(addCommand('cart mein 10 paneer tikka salad combo daal do'), salad);
  assert.deepEqual(addCommand('bhai do plate paneer tika dal do'), { quantity: 2, name: 'paneer tika' });
  assert.deepEqual(addCommand('ad 3 chiken biryani to crt pls'), { quantity: 3, name: 'chiken biryani' });
  assert.deepEqual(addCommand('dal makhani add karo'), { quantity: 1, name: 'dal makhani' });
  assert.deepEqual(addCommand('2 paneer tikka from urban darbar cart me'), { quantity: 2, name: 'paneer tikka', shop: 'urban darbar' });
  for (const t of ['paneer mat add karo', 'kya add kar sakte ho', 'kuch spicy add karo', 'dal makhani dikhao', '2 biryani and 1 dosa add karo'])
    assert.equal(addCommand(t), null, t);
  assert.equal(fixSpelling('paneer tika briyani', 4), 'paneer tikka biryani');
});

test('allergies typed in Hinglish or wrongly are still caught', () => {
  const read = (t) => tighten({ diet: 'nonveg', allergens: [] }, t, { allergens: new Set() }).allergens;
  for (const t of ['mujhe peanut se allergy hai', 'im alergic to penuts', 'bina peanut ke kuch do', 'no peenut'])
    assert.deepEqual(read(t), ['peanut'], t);
  assert.deepEqual(read('diary allergy'), ['dairy']);
});

test('the app answers in the language of the user', async () => {
  assert.equal(languageOf('kuch spicy dikhao'), 'hi');
  assert.equal(languageOf('show me something spicy'), 'en');
  assert.equal(languageOf('ok'), undefined);
  assert.deepEqual(askedLanguage('Hinglish'), { lang: 'hi', only: true });
  assert.deepEqual(askedLanguage('switch to english please'), { lang: 'en', only: true });
  assert.deepEqual(askedLanguage('no hinglish, english'), { lang: 'en', only: true });
  assert.deepEqual(askedLanguage('show biryani in hinglish'), { lang: 'hi', only: false });
  const user = await makeUser();
  user.city = 'Mumbai';
  const events = await say(user, '10 paneer tikka salad(combo) add kar do cart main', []);
  assert.equal(asked, 0);
  assert.match(events.at(-1).text, /cart mein daal diya/);
  assert.match((await say(user, '2 biryani aur 1 dosa chahiye', Array(12).fill('nothing'))).at(-1).text, /Kaunsa|nahi/);
});

test('a chat where the AI reused a call id keeps working', async () => {
  const user = await makeUser();
  await say(user, 'show me biryani', [{ tool: 'search_restaurants' }, 'one']);
  await say(user, 'show me dosa', [{ tool: 'search_restaurants' }, 'two']);
  const events = await say(user, 'show me more', ['three']);
  assert.equal(asked, 1);
  assert.equal(events.at(-1).text, 'three');
});

test('after "which one?" the dish name alone is enough, and the count is kept', async () => {
  const user = await makeUser();
  user.city = 'Mumbai';
  const asks = await say(user, 'add 3 biryani to cart', []);
  assert.equal(asked, 0);
  const name = asks.at(-1).text.match(/\*\*(.+?)\*\*/)[1];
  const events = await say(user, name.toLowerCase(), []);
  assert.equal(asked, 0);
  assert.equal(events.find((e) => e.type === 'cart').cart.items[0].quantity, 3);
});

test('"order 10 ... kar do" adds, shows the bill and waits for yes', async () => {
  const user = await makeUser();
  user.city = 'Mumbai';
  const events = await say(user, 'aisa karo 10 panner tikka salad (combo)order kar do', []);
  assert.equal(asked, 0);
  assert.equal(events.find((e) => e.type === 'cart').cart.items[0].quantity, 10);
  assert.ok(events.some((e) => e.type === 'bill'));
  assert.match(events.at(-1).text, /yes\/no/);
  assert.equal(await orders(user), 0);
  for (const t of ['order kar do', 'place my order', 'cancel my order', 'where is my order', 'track order'])
    assert.equal(addCommand(t), null, t);
});

test('brackets in a dish name do not hide it from search', () => {
  const user = { city: 'Mumbai', diet: 'nonveg', allergens: [] };
  const found = findRestaurants(user, { dishQuery: 'paneer tikka salad combo' });
  assert.ok(found.length && found.every((r) => r.topDishes.every((d) => d.name.includes('(Combo)'))));
});

test('a big order goes through with natural yeses and never gets stuck', async () => {
  for (const t of ['yeah sure', 'order place kar do', 'haan bhai', 'ha', 'theek hai', 'ok sure', 'confirm karo']) assert.ok(isYes(t), t);
  for (const t of ['do', 'ji', 'cart empty kar do', 'ok?', 'yes add one more']) assert.ok(!isYes(t), t);
  const user = await makeUser();
  const big = { tool: 'add_to_cart', args: { restaurantId: shop.id, dishId: dish.id, quantity: 20 } };
  await say(user, 'twenty of these', [big, { tool: 'preview_order' }]);
  assert.match((await say(user, 'order place kar do', [])).at(-1).text, /Ek baar aur yes/);
  assert.equal(await orders(user), 0);
  // other talk in between: the next yes shows a fresh bill, it does not place
  await say(user, 'what is in this order?', ['Your order has twenty.']);
  assert.match((await say(user, 'yes', [])).at(-1).text, /place kar doon/);
  assert.equal(await orders(user), 0);
  await say(user, 'yeah sure', []);
  await say(user, 'yes', []);
  assert.equal(await orders(user), 1);
});

test('typing mistakes in a dish name still add the right dish', () => {
  for (const t of ['panner tikka slaad combo', 'paner tika sald combbo', 'panneer tikka salad (combo)'])
    assert.equal(fixSpelling(t, 4), 'paneer tikka salad combo', t);
});

test('the chosen language stays until the user asks to change', async () => {
  const user = await makeUser();
  assert.match((await say(user, 'Hinglish', [])).at(-1).text, /Hinglish mein/);
  // an English sentence does not change it
  await say(user, 'show me my cart please', ['ok']);
  assert.match((await say(user, 'clear my cart', [])).at(-1).text, /khali/);
  await say(user, 'english', []);
  assert.match((await say(user, 'cart khali kar do', [])).at(-1).text, /empty/);
});

test('Vaaya is asked first, and Cohere takes over when it is shut', async () => {
  const user = await makeUser();
  const cohereKey = process.env.LLM_API_KEY;
  process.env.LLM_API_KEY = 'test';
  process.env.VAAYA_API_KEY = 'test';
  process.env.VAAYA_URL = `${process.env.LLM_URL}/vaaya`;
  try {
    models = [];
    const events = await say(user, 'show me something spicy', [{ tool: 'search_restaurants', args: { minSpice: 3 } }, 'Which one?']);
    assert.ok(events.some((e) => e.type === 'board'));
    assert.equal(events.at(-1).text, 'Which one?');
    assert.deepEqual(models, Array(2).fill('deepseek/deepseek-v4.1-flash:free'));
    models = [];
    assert.equal((await say(user, 'thanks a lot genie', ['limit', 'welcome'])).at(-1).text, 'welcome');
    assert.deepEqual(models, ['deepseek/deepseek-v4.1-flash:free', 'command-a-reasoning-08-2025']);
  } finally {
    delete process.env.VAAYA_API_KEY;
    if (cohereKey === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = cohereKey;
  }
});

test('"cancel the order" works right after ordering, and asks when unsure', async () => {
  for (const x of ['cancel the order', 'cancel the order in my orders', 'order cancel kar do', 'cancle my order', 'cancel it'])
    assert.equal(orderCommand(x), 'cancel', x);
  for (const x of ['where is my order', 'track my order', 'mera order kaha hai']) assert.equal(orderCommand(x), 'track', x);
  for (const x of ["don't cancel my order", 'cancel karna kaise hota hai', 'clear my cart', 'show me biryani'])
    assert.equal(orderCommand(x), null, x);
  const user = await makeUser();
  const buy = async () => { await say(user, 'get one', [add, { tool: 'preview_order' }]); await say(user, 'yes', []); };
  await buy();
  await buy();
  assert.match((await say(user, 'where is my order', [])).at(-1).text, /placed/);
  assert.match((await say(user, 'cancel the order', [])).at(-1).text, /Cancelled/); // the one just placed
  assert.equal(asked, 0);
  await buy();
  await say(user, 'New topic', ['ok']);
  await query(`UPDATE chats SET data = data - 'lastOrder' WHERE user_id = $1`, [user.id]);
  assert.match((await say(user, 'cancel my order', [])).at(-1).text, /Which order/);
  assert.match((await say(user, 'all', [])).at(-1).text, /Cancelled/);
  assert.match((await say(user, 'cancel my order', [])).at(-1).text, /no open order/);
  assert.equal(asked, 0);
});

test('"again order same but two" and a bare dish name need no AI', async () => {
  assert.deepEqual(repeatCommand('again order same but two'), { quantity: 2 });
  assert.deepEqual(repeatCommand('wahi wala dobara mangwa do'), { quantity: null });
  assert.equal(repeatCommand('show me the same'), null);
  const user = await makeUser();
  await say(user, 'get one', [add, { tool: 'preview_order' }]);
  await say(user, 'yes', []);
  await say(user, 'cancel it', []);
  const events = await say(user, 'again order same but two', []);
  assert.equal(events.find((e) => e.type === 'cart').cart.items[0].quantity, 2);
  assert.ok(events.some((e) => e.type === 'bill'));
  const found = await say(user, dish.name, []);
  assert.ok(found.some((e) => e.type === 'board'));
  assert.equal(asked, 0);
});

test('a placed order shows one card, and can be cancelled by its number', async () => {
  const user = await makeUser();
  await say(user, 'get one', [add, { tool: 'preview_order' }]);
  const events = await say(user, 'yes', []);
  assert.equal(events.filter((e) => e.type === 'order').length, 1);
  assert.equal(events.filter((e) => e.type === 'text').length, 0);
  const code = events.find((e) => e.type === 'order').order.orderId.slice(0, 8).toUpperCase();
  assert.match((await say(user, `cancel ${code}`, [])).at(-1).text, /Cancelled.*#/);
});

test('speech becomes a clean line of text, with no hint sentence sent', async () => {
  Object.assign(process.env, { VAAYA_URL: process.env.LLM_URL, VAAYA_API_KEY: 'test' });
  assert.equal(await transcribe(Buffer.from('sound'), 'audio/webm;codecs=opus', 'en'), 'Add two biryani please');
  assert.match(heard, /speech\.webm/);
  assert.match(heard, /vaaya\/free/);
  assert.doesNotMatch(heard, /name="prompt"/);
  delete process.env.VAAYA_URL;
  delete process.env.VAAYA_API_KEY;
});

test('Hindi speech is written in English letters and understood', () => {
  const text = romanize('दो पनीर टिक्का कार्ट में डाल दो');
  assert.equal(text, 'do paneer tikka kart mein dal do');
  assert.deepEqual(addCommand(text), { quantity: 2, name: 'paneer tikka' });
  assert.deepEqual(addCommand('Can you order masala dosa'), { quantity: 1, name: 'masala dosa', order: true });
  assert.equal(romanize('बिरयानी ऑर्डर करना है'), 'biryani order karna hai');
  assert.deepEqual(tighten({ diet: 'nonveg', allergens: [] }, romanize('मुझे मूंगफली से एलर्जी है'), { allergens: new Set() }).allergens, ['peanut']);
});

test('the spare key is used when the first one is used up', async () => {
  Object.assign(process.env, { VAAYA_URL: process.env.LLM_URL, VAAYA_API_KEY: 'used-up', VAAYA_API_KEY_2: 'spare' });
  try {
    spoken = [];
    const { type, sound } = await speak('Hello there', 'en');
    assert.equal(type, 'audio/mpeg');
    assert.equal(String(sound), 'mp3');
    assert.deepEqual(spoken.map((s) => [s.key, s.voice, s.input]),
      [['Bearer used-up', 'af_heart', 'Hello there'], ['Bearer spare', 'af_heart', 'Hello there']]);
    spoken = [];
    await speak('नमस्ते');
    assert.equal(spoken.at(-1).voice, 'hf_alpha'); // Hindi letters only; Hinglish uses the English voice
    process.env.VAAYA_API_KEY_2 = 'used-up';
    await assert.rejects(speak('Hello', 'hi'), { status: 429 });
  } finally {
    for (const name of ['VAAYA_URL', 'VAAYA_API_KEY', 'VAAYA_API_KEY_2']) delete process.env[name];
  }
});

test('suggestions follow the Indian clock and stay safe for the user', () => {
  const user = { city: 'Pune', diet: 'veg', allergens: [] };
  const at = (time) => suggestNow(user, new Date(`2026-12-25T${time}:00+05:30`));
  assert.match(at('08:00').en, /breakfast/);
  assert.match(at('17:30').en, /snack/);
  assert.match(at('02:00').en, /Late night/);
  for (let hour = 0; hour < 24; hour++) {
    for (const name of at(String(hour).padStart(2, '0') + ':00')?.dishes ?? [])
      assert.ok(dishes.some((d) => d.name.startsWith(name) && d.veg_type === 'veg'), name);
  }
  assert.equal(suggestNow({ ...user, diet: 'unknown' }), null);
  // a set budget is respected, and said out loud when nothing can fit
  const within = suggestNow({ ...user, budget: 250 }, new Date('2026-12-25T13:00:00+05:30'));
  // the budget covers delivery and GST too, not just the food
  assert.ok(within.cards.length && within.cards.every((c) => c.price + 49 + Math.round(c.price * 0.05) + 9 <= 250));
  assert.match(suggestNow({ ...user, budget: 1 }).en, /Nothing fits/);
});

test('a limit covers delivery and GST', () => {
  for (const limit of [150, 250, 300, 350, 400, 2000]) {
    const price = dishCap(limit);
    const total = (p) => p + 49 + Math.round(p * 0.05) + 9;
    assert.ok(total(price) <= limit && total(price + 1) > limit, String(limit));
  }
  assert.equal(dishCap(40), 0);
});

test('clear cases are answered by code, with no AI', async () => {
  const user = { ...(await makeUser()), allergens: ['egg'] };
  const text = async (message) => (await say(user, message, [])).findLast((e) => e.type === 'text').text;
  assert.match(await text('something nice'), /spicy.*light.*sweet\*\*\?/);
  assert.match(await text('make it two'), /2 of which dish\?/);
  const refusal = await text('egg fried rice please');
  assert.match(refusal, /Egg Fried Rice\*\* has egg.*won't add it/);
  assert.equal(asked, 0);
  assert.equal(unsafeAsk(user, 'egg fried rice').other.dish.startsWith('Egg'), false);
  assert.equal(unsafeAsk({ ...user, allergens: [] }, 'egg fried rice'), null);
  await chat(user, 'add it', () => {}, new AbortController().signal);
  assert.equal((await query('SELECT count(*)::int n FROM cart_items WHERE user_id = $1', [user.id])).rows[0].n, 1);
});

test('a shop that is not there is said plainly', async () => {
  const user = await makeUser();
  const events = await say(user, 'order from Spice House 9999, whatever they recommend', []);
  assert.match(events.findLast((e) => e.type === 'text').text, /could not find \*\*Spice House 9999/);
  assert.equal(asked, 0);
});

test('a big office order needs two yeses', async () => {
  const user = { ...(await makeUser()), city: 'Mumbai' }; // Pune has no paneer biryani
  await query(`UPDATE users SET city = 'Mumbai' WHERE id = $1`, [user.id]);
  const events = await say(user, 'order 10 paneer biryanis for the office', []);
  assert.ok(events.find((e) => e.type === 'bill').bill.total > 2000);
  const first = await say(user, 'yes', []);
  assert.match(first.findLast((e) => e.type === 'text').text, /above Rs 2000/);
  assert.equal(await orders(user), 0);
  await say(user, 'yes', []);
  assert.equal(await orders(user), 1);
  assert.equal(asked, 0);
});

test('group messages are understood', () => {
  assert.equal(joinCode('connect this cart http://localhost:3000/?join=abcd2345 to my account'), 'ABCD2345');
  assert.equal(joinCode('join ABCD2345'), 'ABCD2345');
  assert.equal(joinCode('can I join together'), null);
  for (const x of ['share my cart', 'generate a link for my friend', 'cart ka link bana do', 'start a group order', 'i want to order with friends'])
    assert.ok(wantsShare(x), x);
  for (const x of ["don't share my cart", 'leave the group', 'who is in the group', 'show me biryani', 'add 2 dosa to cart', 'show group cart', 'suggest something to share with friends'])
    assert.ok(!wantsShare(x), x);
  for (const x of ['leave the group', 'end group', 'group band karo']) assert.ok(wantsLeave(x), x);
  const people = [{ id: 1, name: 'Anshu', you: true }, { id: 2, name: 'Riya Sen' }];
  assert.equal(friendIn('add 1 masala dosa for Riya', people).rest, 'add 1 masala dosa');
  assert.equal(friendIn('Riya ke liye 1 dosa add karo', people).rest, '1 dosa add karo');
  assert.equal(friendIn('add 1 dosa', people), null);
});

test('in the chat, a friend connects only after yes and cannot order', async () => {
  const owner = await makeUser();
  const friend = await makeUser();
  await query("UPDATE users SET name = 'Anshu' WHERE id = $1", [owner.id]);
  await query("UPDATE users SET name = 'Riya' WHERE id = $1", [friend.id]);
  assert.ok((await say(owner, 'share my cart', [])).some((e) => e.type === 'groupform'));
  const { code } = await shareCart(owner, { maxFriends: 2, delivery: 'owner', budgetType: 'later' });
  assert.ok((await say(owner, 'give me the group link', [])).some((e) => e.type === 'link' && e.code === code));

  assert.match((await say(friend, `connect this cart to my account ?join=${code}`, [])).at(-1).text, /Anshu.*yes\/no/s);
  assert.equal((await viewCart(friend)).group, undefined); // nothing happens before the yes
  assert.match((await say(friend, 'yes', [])).at(-1).text, /Connected/);
  assert.equal((await viewCart(friend)).group.ownerName, 'Anshu');
  assert.match((await say(friend, `add 1 ${dish.name}`, [])).at(-1).text, /has not set your limit/);
  assert.match((await say(owner, "set Riya's limit to 900", [])).at(-1).text, /900/);
  assert.match((await say(friend, `order 1 ${dish.name}`, [])).at(-1).text, /group cart/);
  assert.match((await say(friend, 'place the order', [])).at(-1).text, /Only \*\*Anshu/);
  assert.equal(await orders(friend), 0);

  await say(owner, `add 1 ${dish.name} for Riya`, []);
  assert.equal((await viewCart(friend)).items[0].quantity, 2);
  assert.match((await say(owner, 'who is in my group', [])).at(-1).text, /Riya\*\*: 2 ×/);
  await say(owner, 'clear my cart', []);
  assert.equal((await viewCart(friend)).items.length, 1); // the friend's food stays
  assert.match((await say(friend, 'leave the group', [])).at(-1).text, /left/);
  assert.equal((await viewCart(owner)).items.length, 0);
  assert.equal(asked, 0); // none of this needed the AI
});

test('the AI cannot add food that passes an amount just said in the chat, unless the user insists', async () => {
  const user = await makeUser();
  const open = new Set(restaurants.filter((r) => r.city === 'Pune' && r.is_open).map((r) => r.id));
  const dish = dishes.find((d) => open.has(d.restaurant_id) && d.price >= 100 && d.price <= 150 && isSafe(d, user));
  const add = { tool: 'add_to_cart', args: { restaurantId: dish.restaurant_id, dishId: dish.id, quantity: 1 } };
  const events = await say(user, 'get me a dessert under 150', [add, 'Done.']);
  assert.equal((await viewCart(user)).items.length, 0, 'the bill would be over Rs 150, so nothing is added');
  assert.match(events.filter((e) => e.type === 'text').map((e) => e.text).join(''), /not added/);
  await say(user, 'add it', [add, 'Added.']);
  assert.equal((await viewCart(user)).items.length, 1, 'the user was told and still wants it');
});

test('a delivery time limit is checked for each dish, not the average of the shop', () => {
  const user = { city: 'Pune', diet: 'nonveg', allergens: [] };
  const found = findRestaurants(user, { maxEtaMinutes: 30, minSpice: 3, maxPrice: 300 }, { shops: Infinity, perShop: Infinity });
  assert.ok(found.length, 'there is spicy food under Rs 300 within 30 minutes');
  for (const shop of found) assert.ok(shop.etaMinutes <= 30);
  const mild = findRestaurants(user, { maxSpice: 1 }, { shops: Infinity, perShop: Infinity });
  assert.ok(mild.every((shop) => shop.topDishes.every((d) => d.spice_level <= 1)));
});

test('"swap the paneer for something less spicy" picks a milder safe dish, with no AI', async () => {
  const user = await makeUser();
  const open = new Set(restaurants.filter((r) => r.city === 'Pune' && r.is_open).map((r) => r.id));
  const hot = dishes.find((d) => open.has(d.restaurant_id) && /paneer/i.test(d.name) && d.spice_level >= 3
    && dishes.some((x) => x.restaurant_id === d.restaurant_id && x.spice_level < d.spice_level && x.veg_type === 'veg'));
  await say(user, 'add it', [{ tool: 'add_to_cart', args: { restaurantId: hot.restaurant_id, dishId: hot.id, quantity: 2 } }, 'Added.']);
  assert.equal((await viewCart(user)).items.length, 1);
  await say(user, 'swap the paneer for something less spicy', []);
  const [item, ...more] = (await viewCart(user)).items;
  assert.equal(more.length, 0);
  assert.notEqual(item.dishId, hot.id);
  assert.equal(item.quantity, 2);
  assert.ok(dishes.find((d) => d.id === item.dishId).spice_level < hot.spice_level);
  assert.equal(await orders(user), 0);
});

test('live tracking sends each order status once and closes when nothing is on the way', async () => {
  const user = await makeUser();
  const sent = [];
  let ended = false;
  const res = { writeHead() {}, on() {}, write: (line) => sent.push(line), end: () => { ended = true; } };
  const { liveOrders } = await import('./live.js');
  await liveOrders(user, res);
  assert.ok(ended);
  assert.equal(sent.length, 0);
});

test('a search with made up filters never ends in a dead end', async () => {
  for (const args of [{ dishQuery: 'light lunch' }, { cuisine: 'Lunch', minRating: '5', maxEtaMinutes: '1' }, { dishQuery: 'dinner', maxPrice: '20' }]) {
    const user = await makeUser();
    const events = await say(user, 'get me a light lunch', [{ tool: 'search_restaurants', args }, 'Here you go.']);
    assert.ok(events.findLast((e) => e.type === 'board')?.board.shops.length, `shows food for ${JSON.stringify(args)}`);
  }
});
