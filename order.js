// Ordering rules. The web routes use these now, the MCP tools will use them later
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { query, transaction } from './db.js';
import { viewCart, seatOf, peopleIn, CartError } from './cart.js';

export const CONFIRM_ABOVE = 2000; // bigger bills need a second yes
export const DELIVERY_FEE = 49; // for each restaurant in the order
const MINUTES = 10;

// The bill is worked out here only. GST: 5% on food, 18% on delivery, whole rupees
async function buildBill(user, db, addressId = null) {
  let address = user.address;
  if (addressId !== null) {
    const { rows } = await db.query('SELECT text FROM addresses WHERE id = $1 AND user_id = $2 AND city = $3',
      [Number(addressId) || 0, user.id, user.city]);
    if (!rows[0]) throw new CartError(404, 'BAD_ADDRESS', 'That address is not available. Please check out again');
    address = rows[0].text;
  }
  const cart = await viewCart(user, db);
  if (cart.group?.role === 'friend') throw new CartError(403, 'NOT_OWNER',
    `Only ${cart.group.ownerName} can place this group order. Bill so far: Rs ${cart.group.bill.total}`);
  if (!cart.items.length) throw new CartError(400, 'EMPTY_CART', 'Your cart is empty');
  const bad = cart.items.find((i) => i.problem);
  if (bad) throw new CartError(400, 'CANNOT_ORDER', bad.problem);
  // in a group, every person's food goes to one address: the owner's, or their own
  const people = cart.group ? await peopleIn(await seatOf(user.id, db), db) : [];
  const eating = people.filter((p) => cart.items.some((i) => i.personId === p.id));
  const addressOf = (p) => (p.owner || cart.group.delivery === 'owner' ? address : p.address);
  const lost = eating.find((p) => !addressOf(p));
  if (lost) throw new CartError(400, 'NO_ADDRESS', lost.owner ? 'Add a delivery address first' : `${lost.name} has no delivery address`);
  // a delivery fee for each shop, for each place
  const drops = cart.group
    ? new Set(cart.items.map((i) => `${i.restaurantId}|${addressOf(eating.find((p) => p.id === i.personId))}`)).size
    : cart.restaurants.length;
  const deliveryFee = DELIVERY_FEE * drops;
  const gst = Math.round(cart.subtotal * 0.05) + Math.round(deliveryFee * 0.18);
  return {
    restaurant: cart.restaurant,
    restaurants: cart.restaurants,
    items: cart.items.map(({ dishId, name, restaurantId, restaurant, price, quantity, lineTotal, personId, person }) =>
      ({ dishId, name, restaurantId, restaurant, price, quantity, lineTotal, ...(personId && { personId, person }) })),
    subtotal: cart.subtotal,
    deliveryFee,
    gst,
    total: cart.subtotal + deliveryFee + gst,
    address,
    addressId,
    city: user.city,
    ...(cart.group && {
      drops,
      delivery: cart.group.delivery,
      people: eating.map((p) => ({ id: p.id, name: p.name, owner: p.owner, address: addressOf(p),
        subtotal: cart.items.filter((i) => i.personId === p.id).reduce((total, i) => total + i.lineTotal, 0) })),
      memberIds: people.filter((p) => !p.owner).map((p) => p.id), // they may see and track this order
      ownerName: cart.group.ownerName,
    }),
  };
}

// The saved budget is for the whole bill. In a group the owner's budget is for the owner's own food
const extras = (user, bill, budget) => ({
  overBudgetBy: budget > 0 ? Math.max(0, (bill.people ? bill.people.find((p) => p.owner)?.subtotal ?? 0 : bill.total) - budget) : 0,
  needsExtraConfirmation: bill.total > CONFIRM_ABOVE,
});

// Shows the bill and creates a confirmation id. It does NOT place an order
export async function previewOrder(user, { addressId = null } = {}) {
  return transaction(user.id, async (db) => {
    const bill = await buildBill(user, db, addressId);
    const confirmationId = randomUUID();
    // one live preview per user: a new one replaces the old one
    const { rows } = await db.query(
      `INSERT INTO previews (id, user_id, snapshot, expires_at)
       VALUES ($1, $2, $3, now() + make_interval(mins => $4))
       ON CONFLICT (user_id) DO UPDATE SET id = $1, snapshot = $3, expires_at = EXCLUDED.expires_at
       RETURNING expires_at`, [confirmationId, user.id, JSON.stringify(bill), MINUTES]);
    const budget = bill.people ? (await viewCart(user, db)).budget : user.budget;
    return { confirmationId, expiresAt: rows[0].expires_at, ...bill, ...extras(user, bill, budget) };
  });
}

// Works only with this user's own, unexpired id, and only if nothing changed since
// askOverBudget is set by MCP: an AI must warn the user and get a yes before passing confirmOverBudget.
// On the website the person sees the warning on the bill, so it stays a warning there
export async function placeOrder(user, { confirmationId, paymentMethod = 'cod', confirmLarge = false, confirmOverBudget = false } = {}, { askOverBudget = false } = {}) {
  if (!['cod', 'upi'].includes(paymentMethod))
    throw new CartError(400, 'BAD_PAYMENT', 'Choose cash on delivery or UPI');
  return transaction(user.id, async (db) => {
    const { rows } = await db.query(
      'SELECT snapshot FROM previews WHERE id = $1 AND user_id = $2 AND expires_at > now()',
      [String(confirmationId), user.id]);
    if (!rows[0]) throw new CartError(400, 'BAD_CONFIRMATION', 'This bill has expired. Please check out again');
    const bill = await buildBill(user, db, rows[0].snapshot.addressId);
    if (!isDeepStrictEqual(bill, rows[0].snapshot))
      throw new CartError(409, 'BILL_CHANGED', 'Your cart or address changed. Please check out again');
    if (bill.total > CONFIRM_ABOVE && confirmLarge !== true)
      throw new CartError(409, 'CONFIRM_LARGE', `This order is above Rs ${CONFIRM_ABOVE}. Please confirm again`);
    if (askOverBudget && confirmOverBudget !== true) {
      const budget = bill.people ? (await viewCart(user, db)).budget : user.budget;
      const over = extras(user, bill, budget).overBudgetBy;
      if (over > 0) throw new CartError(409, 'CONFIRM_OVER_BUDGET',
        `This order is Rs ${over} over the user's budget of Rs ${budget}. Tell the user, and if they say yes send confirmOverBudget=true`);
    }

    const orderId = randomUUID();
    await db.query('INSERT INTO orders (id, user_id, bill, payment_method) VALUES ($1, $2, $3, $4)',
      [orderId, user.id, JSON.stringify(bill), paymentMethod]);
    // the id works once, and the cart is now an order
    await db.query('DELETE FROM previews WHERE user_id = $1', [user.id]);
    await db.query('DELETE FROM carts WHERE user_id = $1', [user.id]);
    await db.query('DELETE FROM food_groups WHERE owner_id = $1', [user.id]); // the group has ordered
    return { orderId, status: 'PLACED', paymentMethod, ...bill };
  });
}

// Status simulator: worked out from the order's age, so it survives a restart
const STEPS = [[0, 'PLACED'], [30, 'ACCEPTED'], [60, 'PREPARING'], [150, 'OUT_FOR_DELIVERY'], [240, 'DELIVERED']];
export const statusAt = (seconds) => STEPS.findLast(([from]) => seconds >= from)?.[1] ?? 'PLACED';
// An order stays open until it is delivered or cancelled, so a tester can always close it
const CLOSED = ['CANCELLED', 'DELIVERED'];

// Your own orders, and group orders you added food to
const SELECT = `SELECT id, user_id, bill, payment_method, status, created_at,
  extract(epoch FROM now() - created_at)::float AS age FROM orders
  WHERE (user_id = $1 OR bill @> jsonb_build_object('memberIds', jsonb_build_array($1::int)))`;

function toOrder(row, user) {
  const status = CLOSED.includes(row.status) ? row.status : statusAt(row.age);
  const shared = row.user_id !== user.id;
  const bill = shared ? { ...row.bill, address: null, addressId: null,
    // other people's addresses stay private
    people: row.bill.people.map((p) => (p.id === user.id ? p : { ...p, address: null })) } : row.bill;
  return { ...bill, orderId: row.id, paymentMethod: row.payment_method,
    createdAt: row.created_at, status, shared, canCancel: !shared && !CLOSED.includes(status) };
}

export async function listOrders(user) {
  const { rows } = await query(`${SELECT} ORDER BY created_at DESC LIMIT 20`, [user.id]);
  return rows.map((row) => toOrder(row, user));
}

export async function trackOrder(user, orderId, db = { query }) {
  const { rows } = await db.query(`${SELECT} AND id = $2`, [user.id, String(orderId)]);
  if (!rows[0]) throw new CartError(404, 'NOT_FOUND', 'Order not found');
  return toOrder(rows[0], user);
}

const closeOrder = (user, orderId, status, code, refusal) => transaction(user.id, async (db) => {
  const order = await trackOrder(user, orderId, db);
  if (order.shared) throw new CartError(403, 'NOT_OWNER', `Only ${order.ownerName}, who placed this order, can do that`);
  if (CLOSED.includes(order.status)) throw new CartError(409, code, refusal);
  await db.query('UPDATE orders SET status = $3 WHERE id = $1 AND user_id = $2', [order.orderId, user.id, status]);
  return { ...order, status, canCancel: false };
});

export const cancelOrder = (user, orderId) =>
  closeOrder(user, orderId, 'CANCELLED', 'CANNOT_CANCEL', 'This order can no longer be cancelled');
export const deliverOrder = (user, orderId) =>
  closeOrder(user, orderId, 'DELIVERED', 'ALREADY_CLOSED', 'This order is already closed');
