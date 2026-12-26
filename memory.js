// What Genie remembers between chats: only food likes and dislikes, allergies and diet that the
// user said about themselves. Plain code finds them (not the AI), so nothing else is ever stored.
// "Your usual" is not stored at all, it is worked out from past orders.
import express from 'express';
import { query } from './db.js';
import { requireUser } from './auth.js';
import { dishes, restaurants } from './search.js';
import { listOrders } from './order.js';

const MAX = 30;
const bare = (name) => name.replace(/\s*\(.*\)/, '').toLowerCase();
// only words about food are worth remembering; longest first, so "paneer tikka" wins over "paneer"
const FOODS = [...new Set([...dishes.map((d) => bare(d.name)), ...restaurants.map((r) => r.cuisine.toLowerCase()),
  ...dishes.flatMap((d) => bare(d.name).split(' ')).filter((w) => w.length > 3),
  'spicy', 'sweet', 'mild', 'sour', 'street food', 'seafood', 'healthy', 'oily', 'coffee', 'onion', 'garlic', 'mushroom', 'cheese'])]
  .sort((a, b) => b.length - a.length);
const foodIn = (text) => FOODS.find((food) => new RegExp(`\\b${food}(s|es)?\\b`).test(text));

const ALLERGY = [/\bi(?:'m| am|m) allergic to ([a-z _,&]+)/, /\bi have (?:a |an )?([a-z _]+?) allergy\b/, /\bmujhe ([a-z ]+?) se allergy(?: hai| he)?\b/];
const DIET = /\b(?:i(?:'m| am|m)|main|mai) (?:a |pure |strictly )*(jain|vegetarian|veg|eggetarian)\b(?: hoon| hu)?/;
const DISLIKE = [/\bi (?:really )?(?:do not|don'?t|never) (?:like|eat|enjoy) ([a-z ]+)/, /\bi (?:really )?(?:hate|dislike) ([a-z ]+)/,
  /\bmujhe ([a-z ]+?) (?:bilkul )?(?:pasand|accha|acha|achha) nahin?\b(?: hai| lagta| lagti| he)?/, /\b(?:main|mai) ([a-z ]+?) nahin? (?:khata|khati)\b(?: hoon| hu)?/];
const LIKE = [/\bi (?:really |also |just )?(?:like|love|enjoy|prefer) ([a-z ]+)/, /\bmy (?:favou?rite|fav)(?: food| dish| thing)? is ([a-z ]+)/,
  /\bmujhe ([a-z ]+?) (?:bahut |bohot |kaafi )?(?:pasand|accha lagta|acha lagta|achha lagta)\b(?: hai| he| hain)?/];

// the things a message says about the user: { facts, rest } where rest is what else was said
export function factsIn(message, allergenWords) {
  let rest = String(message).toLowerCase().replace(/[’]/g, "'");
  const facts = [];
  const take = (pattern, use) => {
    const m = rest.match(pattern);
    if (m && use(m[1].trim()) !== false) rest = rest.replace(m[0], ' ');
  };
  for (const pattern of ALLERGY) {
    take(pattern, (said) => {
      const found = Object.entries(allergenWords).filter(([, words]) => new RegExp(`\\b(${words})\\b`).test(said));
      const names = new Set(found.map(([name]) => name));
      if (/(^|[^e]\s)nuts?\b/.test(said) && !/tree/.test(said)) names.add('peanut').add('tree_nut');
      for (const name of names) facts.push({ kind: 'allergy', value: name });
      return names.size > 0;
    });
  }
  // "I am veg today" is only about today, so it is not kept
  if (!/\b(today|tonight|aaj|abhi|this week)\b/.test(rest))
    take(DIET, (said) => { facts.push({ kind: 'diet', value: said === 'vegetarian' ? 'veg' : said }); });
  if (/\?\s*$/.test(message)) return { facts, rest }; // "do I like spicy?" is a question, not a fact
  const taste = (kind) => (said) => {
    const part = said.split(/\b(?:and|but|so|please|today|now|tonight)\b/)[0].trim();
    if (/^(to|the|this|that|it|one|them)\b/.test(part)) return false; // "I like the second one"
    const food = foodIn(part);
    if (!food) return false;
    // "I prefer less spicy food" is a dislike of spicy
    facts.push({ kind: /^(less|not|no)\b/.test(part) ? 'dislike' : kind, value: food });
    return true;
  };
  for (const pattern of DISLIKE) take(pattern, taste('dislike'));
  for (const pattern of LIKE) take(pattern, taste('like'));
  return { facts, rest };
}

export const describe = ({ kind, value }) => ({ like: `likes ${value}`, dislike: `does not like ${value}`,
  allergy: `allergic to ${value.replace('_', ' ')}`, diet: `eats ${value}` })[kind];

export async function getMemory(userId) {
  const user = await query('SELECT memory_on FROM users WHERE id = $1', [userId]);
  const { rows } = await query('SELECT id, kind, value FROM memories WHERE user_id = $1 ORDER BY id', [userId]);
  return { on: user.rows[0]?.memory_on !== false, items: rows };
}

// saves the new facts and returns the ones that were not known yet
export async function remember(userId, facts) {
  const added = [];
  for (const { kind, value } of facts) {
    const opposite = { like: 'dislike', dislike: 'like' }[kind];
    if (opposite) await query('DELETE FROM memories WHERE user_id = $1 AND kind = $2 AND value = $3', [userId, opposite, value]);
    if (kind === 'diet') await query(`DELETE FROM memories WHERE user_id = $1 AND kind = 'diet' AND value <> $2`, [userId, value]);
    const done = await query(`INSERT INTO memories (user_id, kind, value) VALUES ($1, $2, $3)
      ON CONFLICT (user_id, kind, value) DO NOTHING`, [userId, kind, value]);
    if (done.rowCount) added.push({ kind, value });
  }
  await query(`DELETE FROM memories WHERE user_id = $1 AND id NOT IN
    (SELECT id FROM memories WHERE user_id = $1 ORDER BY id DESC LIMIT ${MAX})`, [userId]);
  return added;
}

export const forget = (userId, id = null) => (id === null
  ? query('DELETE FROM memories WHERE user_id = $1', [userId])
  : query('DELETE FROM memories WHERE user_id = $1 AND id = $2', [userId, Number(id) || 0]));

export const setMemory = (userId, on) => query('UPDATE users SET memory_on = $2 WHERE id = $1', [userId, Boolean(on)]);

// the dish ordered most often, if it was ordered at least twice
export function usualOf(orders, userId) {
  const seen = new Map();
  for (const order of orders) { // newest first
    if (order.status === 'CANCELLED') continue;
    for (const item of new Map(order.items.filter((i) => !i.personId || i.personId === userId).map((i) => [i.dishId, i])).values()) {
      const known = seen.get(item.dishId) ?? { dishId: item.dishId, dish: item.name, price: item.price,
        restaurantId: item.restaurantId, restaurant: item.restaurant, times: 0 };
      known.times++;
      seen.set(item.dishId, known);
    }
  }
  return [...seen.values()].filter((d) => d.times >= 2).sort((a, b) => b.times - a.times)[0] ?? null;
}

// the profile page reads and changes the memory here
export const memory = express.Router();
memory.use(requireUser);
const page = async (user) => {
  const { on, items } = await getMemory(user.id);
  return { on, items: items.map((i) => ({ id: i.id, text: describe(i) })), usual: usualOf(await listOrders(user), user.id) };
};
memory.get('/', async (req, res) => res.json(await page(req.user)));
memory.put('/', async (req, res) => {
  await setMemory(req.user.id, req.body?.on === true);
  res.json(await page(req.user));
});
memory.delete('/:id', async (req, res) => {
  await forget(req.user.id, req.params.id);
  res.json(await page(req.user));
});
memory.delete('/', async (req, res) => {
  await forget(req.user.id);
  res.json(await page(req.user));
});
