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

// Prices and names come from the dataset. Descriptions are never included.
// A cart can hold dishes from several restaurants; each dish knows its own
export async function viewCart(user, db = { query }) {
  const { rows } = await db.query(
    `SELECT i.dish_id, i.quantity FROM carts c
     JOIN cart_items i ON i.user_id = c.user_id
     WHERE c.user_id = $1 ORDER BY i.dish_id`, [user.id]);

  const items = rows.map(({ dish_id, quantity }) => {
    const dish = findDish(dish_id);
    const restaurant = findRestaurant(dish?.restaurant_id);
    const price = dish?.price ?? 0;
    return {
      dishId: dish_id, name: dish?.name ?? 'Unavailable dish', veg_type: dish?.veg_type ?? '',
      restaurantId: restaurant?.id ?? '', restaurant: restaurant?.name ?? '',
      price, quantity, lineTotal: price * quantity,
      // checked again here because the profile may have changed after adding
      problem: blocked(user, dish, restaurant)?.message ?? null,
    };
  });
  const shops = [...new Set(items.map((i) => i.restaurantId))].map(findRestaurant).filter(Boolean)
    .map(({ id, name, is_open }) => ({ id, name, is_open }));
  const subtotal = items.reduce((sum, i) => sum + i.lineTotal, 0);
  return {
    // "restaurant" is the one-line summary, "restaurants" the full list
    restaurant: shops.length
      ? { id: shops[0].id, name: shops.map((r) => r.name).join(' + '), is_open: shops.every((r) => r.is_open) } : null,
    restaurants: shops,
    items: items.sort((a, b) => a.restaurantId.localeCompare(b.restaurantId)),
    subtotal,
    budget: user.budget,
    overBudgetBy: user.budget > 0 ? Math.max(0, subtotal - user.budget) : 0, // 0 = no budget
    canOrder: items.length > 0 && items.every((i) => !i.problem),
  };
}

export async function addItem(user, { restaurantId, dishId, quantity = 1, replace = false } = {}) {
  checkQuantity(quantity);
  const dish = findDish(dishId);
  const problem = blocked(user, dish, findRestaurant(restaurantId));
  if (problem) throw problem;

  await transaction(user.id, async (db) => {
    // replace = start the cart again, only when the user asks for that
    if (replace === true) await db.query('DELETE FROM carts WHERE user_id = $1', [user.id]); // items go with it
    await db.query(`INSERT INTO carts (user_id, restaurant_id) VALUES ($1, $2)
      ON CONFLICT (user_id) DO UPDATE SET updated_at = now()`, [user.id, restaurantId]);
    const line = (await db.query('SELECT quantity FROM cart_items WHERE user_id = $1 AND dish_id = $2',
      [user.id, dishId])).rows[0];
    const total = (line?.quantity ?? 0) + quantity;
    checkQuantity(total);
    await db.query(`INSERT INTO cart_items (user_id, dish_id, quantity) VALUES ($1, $2, $3)
      ON CONFLICT (user_id, dish_id) DO UPDATE SET quantity = $3`, [user.id, dishId, total]);
  });
  return viewCart(user);
}

export async function setQuantity(user, dishId, quantity) {
  checkQuantity(quantity);
  await transaction(user.id, async (db) => {
    const line = (await db.query('SELECT quantity FROM cart_items WHERE user_id = $1 AND dish_id = $2',
      [user.id, dishId])).rows[0];
    if (!line) throw new CartError(404, 'NOT_IN_CART', 'That dish is not in your cart');
    // reducing is always fine, adding more must pass every rule again
    if (quantity > line.quantity) {
      const dish = findDish(dishId);
      const problem = blocked(user, dish, findRestaurant(dish?.restaurant_id));
      if (problem) throw problem;
    }
    await db.query('UPDATE cart_items SET quantity = $3 WHERE user_id = $1 AND dish_id = $2',
      [user.id, dishId, quantity]);
  });
  return viewCart(user);
}

export async function removeItem(user, dishId) {
  await transaction(user.id, async (db) => {
    const gone = await db.query('DELETE FROM cart_items WHERE user_id = $1 AND dish_id = $2', [user.id, dishId]);
    if (!gone.rowCount) throw new CartError(404, 'NOT_IN_CART', 'That dish is not in your cart');
    // an empty cart is deleted
    await db.query(`DELETE FROM carts WHERE user_id = $1
      AND NOT EXISTS (SELECT 1 FROM cart_items WHERE user_id = $1)`, [user.id]);
  });
  return viewCart(user);
}

export async function clearCart(user) {
  await transaction(user.id, (db) => db.query('DELETE FROM carts WHERE user_id = $1', [user.id]));
  return viewCart(user);
}
