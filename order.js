// Ordering rules. The web routes use these now, the MCP tools will use them later
import { randomUUID } from 'node:crypto';
import { transaction } from './db.js';
import { viewCart, CartError } from './cart.js';

export const CONFIRM_ABOVE = 2000; // bigger bills need a second yes
const MINUTES = 5;

// Shows the bill and creates a confirmation id. It does NOT place an order
export async function previewOrder(user) {
  const cart = await viewCart(user);
  if (!cart.items.length) throw new CartError(400, 'EMPTY_CART', 'Your cart is empty');
  const bad = cart.items.find((i) => i.problem);
  if (bad) throw new CartError(400, 'CANNOT_ORDER', bad.problem);

  // Exactly what the user is agreeing to, so it can be compared when ordering
  const bill = {
    restaurant: cart.restaurant,
    items: cart.items.map(({ dishId, name, price, quantity, lineTotal }) =>
      ({ dishId, name, price, quantity, lineTotal })),
    total: cart.subtotal,
    address: user.address,
    city: user.city,
  };
  const confirmationId = randomUUID();
  // one live preview per user: a new one replaces the old one
  const { rows } = await transaction(user.id, (db) => db.query(
    `INSERT INTO previews (id, user_id, snapshot, expires_at)
     VALUES ($1, $2, $3, now() + make_interval(mins => $4))
     ON CONFLICT (user_id) DO UPDATE SET id = $1, snapshot = $3, expires_at = EXCLUDED.expires_at
     RETURNING expires_at`, [confirmationId, user.id, JSON.stringify(bill), MINUTES]));

  return {
    confirmationId,
    expiresAt: rows[0].expires_at,
    ...bill,
    overBudgetBy: cart.overBudgetBy,
    needsExtraConfirmation: bill.total > CONFIRM_ABOVE,
  };
}
