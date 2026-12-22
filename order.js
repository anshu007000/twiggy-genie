// Ordering rules. The web routes use these now, the MCP tools will use them later
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { transaction } from './db.js';
import { viewCart, CartError } from './cart.js';

export const CONFIRM_ABOVE = 2000; // bigger bills need a second yes
export const DELIVERY_FEE = 49; // flat for now, distance pricing can come later
const MINUTES = 10;

// The bill is worked out here only. GST: 5% on food, 18% on delivery, whole rupees
async function buildBill(user, db) {
  const cart = await viewCart(user, db);
  if (!cart.items.length) throw new CartError(400, 'EMPTY_CART', 'Your cart is empty');
  const bad = cart.items.find((i) => i.problem);
  if (bad) throw new CartError(400, 'CANNOT_ORDER', bad.problem);
  const gst = Math.round(cart.subtotal * 0.05) + Math.round(DELIVERY_FEE * 0.18);
  return {
    restaurant: cart.restaurant,
    items: cart.items.map(({ dishId, name, price, quantity, lineTotal }) =>
      ({ dishId, name, price, quantity, lineTotal })),
    subtotal: cart.subtotal,
    deliveryFee: DELIVERY_FEE,
    gst,
    total: cart.subtotal + DELIVERY_FEE + gst,
    address: user.address,
    city: user.city,
  };
}

const extras = (user, bill) => ({
  overBudgetBy: Math.max(0, bill.total - user.budget),
  needsExtraConfirmation: bill.total > CONFIRM_ABOVE,
});

// Shows the bill and creates a confirmation id. It does NOT place an order
export async function previewOrder(user) {
  return transaction(user.id, async (db) => {
    const bill = await buildBill(user, db);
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
    const bill = await buildBill(user, db);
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
