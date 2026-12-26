// The Twiggy MCP server. Every tool calls the same code the website uses,
// so the safety rules live in one place and cannot be skipped from here.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { findRestaurants, menuFor } from './search.js';
import { viewCart, addItem, setQuantity, removeItem, CartError } from './cart.js';
import { previewOrder, placeOrder, trackOrder, cancelOrder } from './order.js';

const Dish = z.object({ id: z.string(), name: z.string(), price: z.number() }).passthrough();
const Line = z.object({ dishId: z.string(), name: z.string(), quantity: z.number() }).passthrough();
const Cart = {
  restaurant: z.object({ id: z.string(), name: z.string() }).passthrough().nullable(),
  items: z.array(Line), subtotal: z.number(), budget: z.number(),
  overBudgetBy: z.number(), canOrder: z.boolean(),
};
const Order = { orderId: z.string(), status: z.string(), total: z.number() };

const reply = (data) => {
  const plain = JSON.parse(JSON.stringify(data)); // dates become text
  return { content: [{ type: 'text', text: JSON.stringify(plain) }], structuredContent: plain };
};
const failure = (e) => {
  if (!(e instanceof CartError)) console.error(e.message);
  const text = e instanceof CartError ? `${e.code}: ${e.message}` : 'Something went wrong, please try again';
  return { isError: true, content: [{ type: 'text', text }] };
};

export function buildServer(user) { // "user" comes from the bearer token, never from tool input
  const server = new McpServer({ name: 'twiggy', version: '1.0.0' });
  const tool = (name, description, input, output, run) =>
    // loose: the reply may carry extra fields (like the full bill) without failing the schema
    server.registerTool(name, { description, inputSchema: input, outputSchema: z.looseObject(output) },
      async (args) => { try { return reply(await run(args)); } catch (e) { return failure(e); } });

  tool('search_restaurants',
    'Find open restaurants in the user\'s city. Results only list dishes that already fit the user\'s diet and allergies. etaMinutes = prep time + travel time.',
    { cuisine: z.string().optional(), dishQuery: z.string().optional().describe('Part of a dish name, e.g. "paneer"'),
      vegOnly: z.boolean().optional(), maxPrice: z.number().optional().describe('Rupees per dish. The bill adds Rs 49 delivery per restaurant and GST, so leave room for them'),
      minRating: z.number().min(0).max(5).optional(), maxEtaMinutes: z.number().optional(),
      minSpice: z.number().int().min(0).max(5).optional().describe('Spice level 0 to 5'),
      maxSpice: z.number().int().min(0).max(5).optional().describe('Use for mild or less spicy food') },
    { count: z.number(), restaurants: z.array(z.object({ id: z.string(), name: z.string(),
        etaMinutes: z.number(), topDishes: z.array(Dish) }).passthrough()) },
    async (filters) => { const restaurants = findRestaurants(user, filters); return { count: restaurants.length, restaurants }; });

  tool('get_menu', 'Menu of one restaurant, already filtered for this user\'s diet and allergies.',
    { restaurantId: z.string() },
    { name: z.string(), is_open: z.boolean(), dishes: z.array(Dish) },
    async ({ restaurantId }) => {
      const menu = menuFor(restaurantId, user);
      if (!menu) throw new CartError(404, 'NOT_FOUND', 'Restaurant not found in your city');
      return menu;
    });

  tool('add_to_cart', 'Add a dish. The cart can hold several restaurants; each adds its own delivery fee. Refused if the dish breaks the diet or allergies or the restaurant is closed. Set replaceCart only if the user asks to start the cart again.',
    { restaurantId: z.string(), dishId: z.string(), quantity: z.number().int().min(1).max(20).default(1),
      replaceCart: z.boolean().default(false),
      memberId: z.number().int().optional().describe('Group order owner only: the friend this food is for (personId from view_cart)') },
    Cart,
    async ({ restaurantId, dishId, quantity, replaceCart, memberId }) =>
      addItem(user, { restaurantId, dishId, quantity, replace: replaceCart, memberId }));

  tool('update_cart_item', 'Set how many of a dish already in the cart. Quantity 0 removes it.',
    { dishId: z.string(), quantity: z.number().int().min(0).max(20),
      memberId: z.number().int().optional().describe('Group order owner only: the friend whose food this is') },
    Cart,
    async ({ dishId, quantity, memberId }) =>
      (quantity ? setQuantity(user, dishId, quantity, memberId) : removeItem(user, dishId, memberId)));

  tool('view_cart', 'Show the cart with totals and whether it is over the user\'s budget.', {}, Cart, () => viewCart(user));

  tool('preview_order', 'Show the final bill and get a confirmation id. Does NOT place an order. Show the bill to the user and wait for a clear yes. If overBudgetBy is above 0, warn the user that the bill is over their budget.',
    { addressId: z.number().int().optional() },
    { confirmationId: z.string(), expiresAt: z.string(), total: z.number(),
      overBudgetBy: z.number(), needsExtraConfirmation: z.boolean() },
    (args) => previewOrder(user, args));

  tool('place_order', 'Place the order. Needs the confirmationId from preview_order (valid 10 minutes, works once). Bills above Rs 2000 also need confirmLarge=true, only after the user says yes again. Bills over the user\'s saved budget also need confirmOverBudget=true, only after the user is warned and says yes.',
    { confirmationId: z.string(), paymentMethod: z.enum(['cod', 'upi']).default('cod'),
      confirmLarge: z.boolean().default(false), confirmOverBudget: z.boolean().default(false) },
    Order,
    (args) => placeOrder(user, args, { askOverBudget: true }));

  tool('track_order', 'Current status: PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED or CANCELLED.',
    { orderId: z.string() }, { ...Order, canCancel: z.boolean() }, ({ orderId }) => trackOrder(user, orderId));

  tool('cancel_order', 'Cancel an order. Possible until it is DELIVERED.',
    { orderId: z.string() }, Order, ({ orderId }) => cancelOrder(user, orderId));

  return server;
}

// One small server per request, so nothing is shared between users
export async function mcpHandler(req, res) {
  const server = buildServer(req.user);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  res.on('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
