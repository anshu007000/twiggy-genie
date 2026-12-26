// All cart rules. The web routes use these now, the MCP tools will use them later.
// "user" is always the logged-in user from the token, never an id sent by the browser.
import { restaurants, dishes, isSafe } from './search.js';
import { query, transaction } from './db.js';

export class CartError extends Error {
  constructor(status, code, message) {
    super(message);
    Object.assign(this, { status, code });
  }
}

const MAX = 20;
const findDish = (id) => dishes.find((d) => d.id === id);
const findRestaurant = (id) => restaurants.find((r) => r.id === id);

function checkQuantity(quantity) {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX)
    throw new CartError(400, 'BAD_QUANTITY', `Quantity must be from 1 to ${MAX}`);
}

// Why this dish cannot be ordered by this user right now, or null if it can
function blocked(user, dish, restaurant) {
  if (!dish || !restaurant || dish.restaurant_id !== restaurant.id)
    return new CartError(404, 'NOT_FOUND', 'That dish is not on this menu');
  if (restaurant.city !== user.city)
    return new CartError(400, 'WRONG_CITY', 'That restaurant does not deliver in your city');
  if (!restaurant.is_open)
    return new CartError(400, 'CLOSED', `${restaurant.name} is closed now`);
  if (!isSafe(dish, user))
    return new CartError(400, 'UNSAFE', `${dish.name} does not fit your diet or allergies`);
  return null;
}

// ---------- group orders: who sits where ----------

// The group this user is in right now, as the owner or as a friend. null = ordering alone
export async function seatOf(userId, db = { query }) {
  const { rows } = await db.query(
    `SELECT g.*, CASE WHEN g.owner_id = $1 THEN 'owner' ELSE 'friend' END AS role
     FROM food_groups g LEFT JOIN group_members m ON m.group_id = g.id AND m.user_id = $1
     WHERE (g.owner_id = $1 OR m.user_id = $1) AND g.expires_at > now()`, [userId]);
  return rows[0] ?? null;
}

export const nameOf = (u) => u.name || u.username || String(u.email).split('@')[0].slice(0, 12);

const PERSON = 'u.id, u.name, u.username, u.email, u.city, u.address, u.diet, u.allergens, u.budget';
// The owner first, then the friends. spend = the limit the owner gave that friend
export async function peopleIn(group, db = { query }) {
  const owner = (await db.query(`SELECT ${PERSON} FROM users u WHERE u.id = $1`, [group.owner_id])).rows[0];
  const friends = (await db.query(`SELECT ${PERSON}, m.budget AS spend FROM group_members m
    JOIN users u ON u.id = m.user_id WHERE m.group_id = $1 ORDER BY m.joined_at, u.id`, [group.id])).rows;
  return [owner, ...friends].map((p) => ({ ...p, name: nameOf(p), owner: p.id === group.owner_id }));
}

// ---------- reading the cart ----------

const OWN = `SELECT i.dish_id, i.quantity FROM carts c
     JOIN cart_items i ON i.user_id = c.user_id
     WHERE c.user_id = $1 ORDER BY i.dish_id`;
const FRIEND = 'SELECT dish_id, quantity FROM group_items WHERE user_id = $1 ORDER BY dish_id';

// Prices and names come from the dataset. Descriptions are never included.
function line(person, { dish_id, quantity }) {
  const dish = findDish(dish_id);
  const restaurant = findRestaurant(dish?.restaurant_id);
  const price = dish?.price ?? 0;
  return {
    dishId: dish_id, name: dish?.name ?? 'Unavailable dish', veg_type: dish?.veg_type ?? '',
    restaurantId: restaurant?.id ?? '', restaurant: restaurant?.name ?? '',
    price, quantity, lineTotal: price * quantity,
    // checked again here because the profile may have changed after adding
    problem: blocked(person, dish, restaurant)?.message ?? null,
  };
}

const sum = (items) => items.reduce((total, i) => total + i.lineTotal, 0);

function summary(items) {
  const shops = [...new Set(items.map((i) => i.restaurantId))].map(findRestaurant).filter(Boolean)
    .map(({ id, name, is_open }) => ({ id, name, is_open }));
  return {
    // "restaurant" is the one-line summary, "restaurants" the full list
    restaurant: shops.length
      ? { id: shops[0].id, name: shops.map((r) => r.name).join(' + '), is_open: shops.every((r) => r.is_open) } : null,
    restaurants: shops,
  };
}

// A cart can hold dishes from several restaurants; each dish knows its own
export async function viewCart(user, db = { query }) {
  const group = await seatOf(user.id, db);
  if (group) return groupCart(group, user, db);
  const items = (await db.query(OWN, [user.id])).rows.map((row) => line(user, row));
  const subtotal = sum(items);
  return {
    ...summary(items),
    items: items.sort((a, b) => a.restaurantId.localeCompare(b.restaurantId)),
    subtotal,
    budget: user.budget,
    overBudgetBy: user.budget > 0 ? Math.max(0, subtotal - user.budget) : 0, // 0 = no budget
    canOrder: items.length > 0 && items.every((i) => !i.problem),
  };
}

// The same cart for everyone in the group, person by person
async function groupCart(group, viewer, db) {
  const people = await peopleIn(group, db);
  const owner = people[0];
  const items = [];
  for (const person of people) {
    const rows = (await db.query(person.owner ? OWN : FRIEND, [person.id])).rows;
    const mine = person.id === viewer.id;
    // each dish is checked against the person who will eat it
    const profile = { ...(mine ? viewer : person), city: owner.city };
    for (const row of rows) {
      const item = line(profile, row);
      if (item.problem?.includes('your diet') && !mine) item.problem = item.problem.replace('your diet', `${person.name}'s diet`);
      if (group.delivery === 'each' && person.city !== owner.city) item.problem = `${person.name} is no longer in ${owner.city}`;
      // food that arrives together: point out what another person is allergic to
      const risk = group.delivery === 'owner' && people.find((other) => other.id !== person.id
        && findDish(row.dish_id)?.allergens.some((a) => other.allergens.includes(a)));
      const has = risk && findDish(row.dish_id).allergens.filter((a) => risk.allergens.includes(a)).join(', ');
      items.push({ ...item, personId: person.id, person: person.name, mine,
        note: risk ? `Has ${has.replace('_', ' ')}: keep it away from ${risk.name}` : null });
    }
  }

  const shared = group.budget_type === 'shared';
  const limited = group.budget_type === 'each' || group.budget_type === 'later';
  const friendsTotal = sum(items.filter((i) => i.personId !== owner.id));
  const listed = people.map((p) => {
    const subtotal = sum(items.filter((i) => i.personId === p.id));
    const limit = p.owner ? group.owner_budget ?? (owner.budget || null) : limited ? p.spend : null;
    return { id: p.id, name: p.name, owner: p.owner, you: p.id === viewer.id, subtotal, limit,
      over: limit ? Math.max(0, subtotal - limit) : 0,
      // the owner needs these to order safely for a friend
      ...(viewer.id === owner.id && { diet: p.diet, allergens: p.allergens }) };
  });
  const me = listed.find((p) => p.you);
  const role = group.role;
  const left = shared ? group.budget - friendsTotal : me.limit === null ? null : me.limit - me.subtotal;

  // one delivery fee for each shop for each place the food goes to
  const place = (personId) => (group.delivery === 'each' ? people.find((p) => p.id === personId).address : owner.address);
  const drops = new Set(items.map((i) => `${i.restaurantId}|${place(i.personId)}`)).size;
  const subtotal = sum(items);
  const deliveryFee = 49 * drops;
  const gst = Math.round(subtotal * 0.05) + Math.round(deliveryFee * 0.18);

  return {
    ...summary(items),
    items: items.sort((a, b) => Number(b.mine) - Number(a.mine) || a.personId - b.personId || a.restaurantId.localeCompare(b.restaurantId)),
    subtotal,
    budget: role === 'owner' ? me.limit ?? 0 : shared ? group.budget : me.limit ?? 0,
    overBudgetBy: role === 'owner' ? me.over : 0,
    canOrder: role === 'owner' && items.length > 0 && items.every((i) => !i.problem),
    group: {
      role, ownerName: owner.name, delivery: group.delivery, budgetType: group.budget_type,
      budget: group.budget, friendsTotal, left, people: listed,
      maxFriends: group.max_friends, friends: people.length - 1,
      ...(role === 'owner' && { code: group.code, ownerBudget: group.owner_budget }),
      bill: { subtotal, deliveryFee, gst, total: subtotal + deliveryFee + gst, drops },
    },
  };
}

// ---------- changing the cart ----------

// Changes to one group wait in line behind its owner, so two people cannot clash
async function inCart(user, work) {
  const seat = await seatOf(user.id);
  const lock = seat?.owner_id ?? user.id;
  return transaction(lock, async (db) => {
    const group = await seatOf(user.id, db);
    if ((group?.owner_id ?? user.id) !== lock) throw new CartError(409, 'GROUP_CHANGED', 'The group just changed. Please try again');
    return work(db, group, group ? await peopleIn(group, db) : null);
  });
}

// Whose food is being changed. Friends can only touch their own
function seatFor(user, group, people, memberId) {
  const id = memberId === undefined || memberId === null || memberId === '' ? user.id : Number(memberId);
  if (!group) {
    if (id !== user.id) throw new CartError(400, 'NO_GROUP', 'You are not in a group order');
    return null;
  }
  if (id !== user.id && group.role !== 'owner')
    throw new CartError(403, 'NOT_YOURS', `You can only change your own food. Ask ${people[0].name}`);
  const person = people.find((p) => p.id === id);
  if (!person) throw new CartError(404, 'NOT_IN_GROUP', 'That person is not in your group');
  return person;
}

// May this person have this dish? The message names them if it is not the speaker
function mustAllow(user, person, owner, dish) {
  const profile = !person || person.id === user.id ? user : person;
  const problem = blocked({ ...profile, city: owner?.city ?? user.city }, dish, findRestaurant(dish?.restaurant_id));
  if (!problem) return;
  if (problem.code === 'UNSAFE' && profile !== user)
    problem.message = `${dish.name} does not fit ${person.name}'s diet or allergies`;
  throw problem;
}

// A friend's limit is strict. The owner pays, so the owner only gets a warning on screen
async function mustFit(db, group, people, person, extra) {
  if (!group || group.role !== 'friend' || extra <= 0) return;
  const spent = async (id) => sum((await db.query(FRIEND, [id])).rows.map((row) => line(person, row)));
  if (group.budget_type === 'shared') {
    let used = 0;
    for (const p of people.slice(1)) used += await spent(p.id);
    if (used + extra > group.budget) throw new CartError(400, 'OVER_LIMIT',
      `Friends share a budget of Rs ${group.budget}, and only Rs ${Math.max(0, group.budget - used)} is left`);
  } else if (group.budget_type !== 'none') {
    if (person.spend === null) throw new CartError(400, 'NO_LIMIT_YET',
      `${people[0].name} has not set your limit yet. Please ask them`);
    const used = await spent(person.id);
    if (used + extra > person.spend) throw new CartError(400, 'OVER_LIMIT',
      `Your limit is Rs ${person.spend}, and only Rs ${Math.max(0, person.spend - used)} is left`);
  }
}

// The owner's food is in the normal cart. A friend's food is kept beside it
const isFriend = (person) => Boolean(person) && !person.owner;
const readLine = async (db, id, friend, dishId) => (await db.query(
  `SELECT quantity FROM ${friend ? 'group_items' : 'cart_items'} WHERE user_id = $1 AND dish_id = $2`, [id, dishId])).rows[0];

export async function addItem(user, { restaurantId, dishId, quantity = 1, replace = false, memberId } = {}) {
  checkQuantity(quantity);
  const dish = findDish(dishId);
  if (!dish || dish.restaurant_id !== restaurantId || !findRestaurant(restaurantId))
    throw new CartError(404, 'NOT_FOUND', 'That dish is not on this menu');

  await inCart(user, async (db, group, people) => {
    const person = seatFor(user, group, people, memberId);
    mustAllow(user, person, people?.[0], dish);
    const id = person?.id ?? user.id;
    const friend = isFriend(person);
    // replace = start this person's food again, only when the user asks for that
    if (replace === true) await db.query(`DELETE FROM ${friend ? 'group_items' : 'carts'} WHERE user_id = $1`, [id]);
    if (!friend) await db.query(`INSERT INTO carts (user_id, restaurant_id) VALUES ($1, $2)
      ON CONFLICT (user_id) DO UPDATE SET updated_at = now()`, [id, restaurantId]);
    const total = ((await readLine(db, id, friend, dishId))?.quantity ?? 0) + quantity;
    checkQuantity(total);
    await mustFit(db, group, people, person, dish.price * quantity);
    await db.query(`INSERT INTO ${friend ? 'group_items' : 'cart_items'} (user_id, dish_id, quantity) VALUES ($1, $2, $3)
      ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = $3`, [id, dishId, total]);
  });
  return viewCart(user);
}

// Finds the line being changed. An owner naming no one may mean the only friend who has that dish
async function findLine(db, user, group, people, dishId, memberId) {
  let person = seatFor(user, group, people, memberId);
  let found = await readLine(db, person?.id ?? user.id, isFriend(person), dishId);
  if (!found && group && (memberId === undefined || memberId === null)) {
    const others = [];
    for (const p of people.filter((p) => p.id !== user.id))
      if (await readLine(db, p.id, !p.owner, dishId)) others.push(p);
    if (others.length && group.role === 'friend')
      throw new CartError(403, 'NOT_YOURS', `Only ${people[0].name} can change that. You can change your own food`);
    if (others.length > 1) throw new CartError(400, 'WHOSE', `Whose one? ${others.map((p) => p.name).join(' or ')}`);
    if (others.length) [person, found] = [others[0], await readLine(db, others[0].id, !others[0].owner, dishId)];
  }
  if (!found) throw new CartError(404, 'NOT_IN_CART', 'That dish is not in your cart');
  return { person, id: person?.id ?? user.id, friend: isFriend(person), quantity: found.quantity };
}

export async function setQuantity(user, dishId, quantity, memberId) {
  checkQuantity(quantity);
  await inCart(user, async (db, group, people) => {
    const old = await findLine(db, user, group, people, dishId, memberId);
    // reducing is always fine, adding more must pass every rule again
    if (quantity > old.quantity) {
      const dish = findDish(dishId);
      mustAllow(user, old.person, people?.[0], dish);
      await mustFit(db, group, people, old.person, dish.price * (quantity - old.quantity));
    }
    await db.query(`UPDATE ${old.friend ? 'group_items' : 'cart_items'} SET quantity = $3
      WHERE user_id = $1 AND dish_id = $2`, [old.id, dishId, quantity]);
  });
  return viewCart(user);
}

// an empty cart is deleted
const tidy = (db, id) => db.query(`DELETE FROM carts WHERE user_id = $1
  AND NOT EXISTS (SELECT 1 FROM cart_items WHERE user_id = $1)`, [id]);

export async function removeItem(user, dishId, memberId) {
  await inCart(user, async (db, group, people) => {
    const old = await findLine(db, user, group, people, dishId, memberId);
    await db.query(`DELETE FROM ${old.friend ? 'group_items' : 'cart_items'} WHERE user_id = $1 AND dish_id = $2`,
      [old.id, dishId]);
    if (!old.friend) await tidy(db, old.id);
  });
  return viewCart(user);
}

// Clears your own food only. In a group, other people's food stays
export async function clearCart(user) {
  await inCart(user, (db, group) => db.query(
    `DELETE FROM ${group?.role === 'friend' ? 'group_items' : 'carts'} WHERE user_id = $1`, [user.id]));
  return viewCart(user);
}
