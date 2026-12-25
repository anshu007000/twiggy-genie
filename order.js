// Ordering rules. The web routes use these now, the MCP tools will use them later
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { query, transaction } from './db.js';
import { viewCart, CartError } from './cart.js';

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
  if (!cart.items.length) throw new CartError(400, 'EMPTY_CART', 'Your cart is empty');
  const bad = cart.items.find((i) => i.problem);
  if (bad) throw new CartError(400, 'CANNOT_ORDER', bad.problem);
  const deliveryFee = DELIVERY_FEE * cart.restaurants.length;
  const gst = Math.round(cart.subtotal * 0.05) + Math.round(deliveryFee * 0.18);
  return {
    restaurant: cart.restaurant,
    restaurants: cart.restaurants,
    items: cart.items.map(({ dishId, name, restaurantId, restaurant, price, quantity, lineTotal }) =>
      ({ dishId, name, restaurantId, restaurant, price, quantity, lineTotal })),
    subtotal: cart.subtotal,
    deliveryFee,
    gst,
    total: cart.subtotal + deliveryFee + gst,
    address,
    addressId,
    city: user.city,
  };
}

const extras = (user, bill) => ({
  overBudgetBy: user.budget > 0 ? Math.max(0, bill.total - user.budget) : 0,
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
    return { confirmationId, expiresAt: rows[0].expires_at, ...bill, ...extras(user, bill) };
  });
}

// Works only with this user's own, unexpired id, and only if nothing changed since
export async function placeOrder(user, { confirmationId, paymentMethod = 'cod', confirmLarge = false } = {}) {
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

    const orderId = randomUUID();
    await db.query('INSERT INTO orders (id, user_id, bill, payment_method) VALUES ($1, $2, $3, $4)',
      [orderId, user.id, JSON.stringify(bill), paymentMethod]);
    // the id works once, and the cart is now an order
    await db.query('DELETE FROM previews WHERE user_id = $1', [user.id]);
    await db.query('DELETE FROM carts WHERE user_id = $1', [user.id]);
    return { orderId, status: 'PLACED', paymentMethod, ...bill };
  });
}

// Status simulator: worked out from the order's age, so it survives a restart
const STEPS = [[0, 'PLACED'], [30, 'ACCEPTED'], [60, 'PREPARING'], [150, 'OUT_FOR_DELIVERY'], [240, 'DELIVERED']];
export const statusAt = (seconds) => STEPS.findLast(([from]) => seconds >= from)?.[1] ?? 'PLACED';
// An order stays open until it is delivered or cancelled, so a tester can always close it
const CLOSED = ['CANCELLED', 'DELIVERED'];

const SELECT = `SELECT id, bill, payment_method, status, created_at,
  extract(epoch FROM now() - created_at)::float AS age FROM orders WHERE user_id = $1`;

function toOrder(row) {
  const status = CLOSED.includes(row.status) ? row.status : statusAt(row.age);
  return { ...row.bill, orderId: row.id, paymentMethod: row.payment_method,
    createdAt: row.created_at, status, canCancel: !CLOSED.includes(status) };
}

export async function listOrders(user) {
  const { rows } = await query(`${SELECT} ORDER BY created_at DESC LIMIT 20`, [user.id]);
  return rows.map(toOrder);
}

export async function trackOrder(user, orderId, db = { query }) {
  const { rows } = await db.query(`${SELECT} AND id = $2`, [user.id, String(orderId)]);
  if (!rows[0]) throw new CartError(404, 'NOT_FOUND', 'Order not found');
  return toOrder(rows[0]);
}

const closeOrder = (user, orderId, status, code, refusal) => transaction(user.id, async (db) => {
  const order = await trackOrder(user, orderId, db);
  if (CLOSED.includes(order.status)) throw new CartError(409, code, refusal);
  await db.query('UPDATE orders SET status = $3 WHERE id = $1 AND user_id = $2', [order.orderId, user.id, status]);
  return { ...order, status, canCancel: false };
});

export const cancelOrder = (user, orderId) =>
  closeOrder(user, orderId, 'CANCELLED', 'CANNOT_CANCEL', 'This order can no longer be cancelled');
export const deliverOrder = (user, orderId) =>
  closeOrder(user, orderId, 'DELIVERED', 'ALREADY_CLOSED', 'This order is already closed');
