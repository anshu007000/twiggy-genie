// Group orders: friends add food to the owner's cart through a link.
// The owner pays, so only the owner places or cancels the order and sets the limits.
// The cart rules themselves are in cart.js
import { randomInt } from 'node:crypto';
import { query, transaction } from './db.js';
import { CartError, seatOf, peopleIn, viewCart, nameOf } from './cart.js';

const HOURS = 6; // a group closes by itself after this
const DELIVERY = ['owner', 'each']; // all to the owner, or each person's food to their own address
const BUDGETS = ['none', 'shared', 'each', 'later']; // later = the owner sets each limit after they join
const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no 0/O or 1/I mix-ups
const newCode = () => Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join('');

const bad = (code, message, status = 400) => new CartError(status, code, message);
const amount = (value, what) => {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 100000) throw bad('BAD_BUDGET', `Type ${what} from 1 to 100000 rupees`);
  return n;
};
const empty = (value) => value === undefined || value === null || value === '';

// What the form sent, checked
function settings({ maxFriends, delivery, budgetType, budget, ownerBudget }) {
  const count = Number(maxFriends);
  if (!Number.isInteger(count) || count < 1 || count > 10) throw bad('BAD_COUNT', 'Choose from 1 to 10 friends');
  if (!DELIVERY.includes(delivery)) throw bad('BAD_DELIVERY', 'Choose where the food should go');
  if (!BUDGETS.includes(budgetType)) throw bad('BAD_BUDGET', 'Choose a budget option');
  return [count, delivery, budgetType,
    budgetType === 'shared' || budgetType === 'each' ? amount(budget, 'the budget') : null,
    empty(ownerBudget) ? null : amount(ownerBudget, 'your own budget')];
}

const tidyOld = () => query('DELETE FROM food_groups WHERE expires_at <= now()');

export async function createGroup(user, form = {}) {
  const values = settings(form);
  if (!user.address) throw bad('NO_ADDRESS', 'Add a delivery address first');
  await tidyOld();
  await transaction(user.id, async (db) => {
    const seat = await seatOf(user.id, db);
    if (seat) throw bad('IN_GROUP', seat.role === 'owner' ? 'You already have a group link' : 'Leave your friend\'s group first', 409);
    await db.query(`INSERT INTO food_groups
      (owner_id, code, max_friends, delivery, budget_type, budget, owner_budget, expires_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, now() + make_interval(hours => $8))`,
      [user.id, newCode(), ...values, HOURS]);
  });
  return viewCart(user);
}

// Changes made by the owner, one at a time
const asOwner = (user, work) => transaction(user.id, async (db) => {
  const group = await seatOf(user.id, db);
  if (group?.role !== 'owner') throw bad('NOT_OWNER', 'Only the person who shared the cart can do that', 403);
  return work(db, group);
});

export async function updateGroup(user, form = {}) {
  await asOwner(user, async (db, group) => {
    const [count, delivery, budgetType, budget, ownerBudget] = settings({
      maxFriends: form.maxFriends ?? group.max_friends, delivery: form.delivery ?? group.delivery,
      budgetType: form.budgetType ?? group.budget_type, budget: form.budget ?? group.budget,
      ownerBudget: form.ownerBudget === undefined ? group.owner_budget : form.ownerBudget });
    const people = await peopleIn(group, db);
    if (count < people.length - 1) throw bad('BAD_COUNT', `${people.length - 1} friends have already joined`);
    const moved = delivery === 'each' && people.find((p) => !p.address || p.city !== people[0].city);
    if (moved) throw bad('NO_ADDRESS', `${moved.name} has no delivery address in ${people[0].city}`);
    await db.query(`UPDATE food_groups SET max_friends = $2, delivery = $3, budget_type = $4, budget = $5,
      owner_budget = $6 WHERE id = $1`, [group.id, count, delivery, budgetType, budget, ownerBudget]);
    // "the same limit for each" is given to everyone already in
    if (budgetType === 'each' && (budgetType !== group.budget_type || budget !== group.budget))
      await db.query('UPDATE group_members SET budget = $2 WHERE group_id = $1', [group.id, budget]);
  });
  return viewCart(user);
}

// The owner can change one friend's limit at any time
export async function setLimit(user, memberId, value) {
  const limit = amount(value, 'the limit');
  await asOwner(user, async (db, group) => {
    if (!['each', 'later'].includes(group.budget_type))
      throw bad('NO_PERSON_LIMIT', 'This group does not use a limit for each person');
    const done = await db.query('UPDATE group_members SET budget = $3 WHERE group_id = $1 AND user_id = $2',
      [group.id, Number(memberId) || 0, limit]);
    if (!done.rowCount) throw bad('NOT_IN_GROUP', 'That person is not in your group', 404);
  });
  return viewCart(user);
}

// Removing a friend also removes their food
export async function removeMember(user, memberId) {
  await asOwner(user, async (db, group) => {
    const done = await db.query('DELETE FROM group_members WHERE group_id = $1 AND user_id = $2',
      [group.id, Number(memberId) || 0]);
    if (!done.rowCount) throw bad('NOT_IN_GROUP', 'That person is not in your group', 404);
  });
  return viewCart(user);
}

// The owner ends the group; a friend only leaves it
export async function leaveGroup(user) {
  const seat = await seatOf(user.id);
  if (!seat) throw bad('NO_GROUP', 'You are not in a group order', 404);
  await transaction(seat.owner_id, (db) => (seat.role === 'owner'
    ? db.query('DELETE FROM food_groups WHERE id = $1', [seat.id])
    : db.query('DELETE FROM group_members WHERE user_id = $1', [user.id])));
  return viewCart(user);
}

// May this user join with this code? The same checks run when they say yes
async function check(user, code, db) {
  const group = (await db.query('SELECT * FROM food_groups WHERE code = $1 AND expires_at > now()',
    [String(code ?? '').trim().toUpperCase()])).rows[0];
  if (!group) throw bad('NOT_FOUND', 'This group link is wrong or has closed. Ask for a new one', 404);
  if (group.owner_id === user.id) throw bad('OWN_LINK', 'This is your own link. Send it to a friend');
  const seat = await seatOf(user.id, db);
  if (seat) throw bad('IN_GROUP', seat.id === group.id ? 'You are already in this group'
    : seat.role === 'owner' ? 'You have your own group open. End it first' : 'Leave your other group first', 409);
  const people = await peopleIn(group, db);
  const owner = people[0];
  if (people.length - 1 >= group.max_friends) throw bad('FULL', `${owner.name}'s group is full`, 409);
  if (user.city !== owner.city) throw bad('WRONG_CITY', `${owner.name} is ordering in ${owner.city}, but your city is ${user.city}`);
  if (group.delivery === 'each' && !user.address)
    throw bad('NO_ADDRESS', 'Add your delivery address first, your food will come to you');
  return { group, owner, people };
}

// What a friend sees before saying yes
export async function invite(user, code) {
  const { group, owner, people } = await check(user, code, { query });
  return { code: group.code, ownerName: owner.name, delivery: group.delivery, budgetType: group.budget_type,
    budget: group.budget, spotsLeft: group.max_friends - (people.length - 1), yourName: nameOf(user) };
}

export async function joinGroup(user, code) {
  await tidyOld();
  const found = await check(user, code, { query });
  await transaction(found.group.owner_id, async (db) => {
    const { group } = await check(user, code, db); // again, now that nobody can slip in
    await db.query('INSERT INTO group_members (group_id, user_id, budget) VALUES ($1, $2, $3)',
      [group.id, user.id, group.budget_type === 'each' ? group.budget : null]);
  });
  return viewCart(user);
}
