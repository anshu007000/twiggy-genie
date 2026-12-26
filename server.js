import express from 'express';
import { searchDishes, restaurantsIn, menuFor } from './search.js';
import { setup } from './db.js';
import { viewCart, addItem, setQuantity, removeItem, clearCart, CartError } from './cart.js';
import { listAddresses, addAddress, removeAddress, makeDefault } from './address.js';
import { previewOrder, placeOrder, listOrders, trackOrder, cancelOrder, deliverOrder } from './order.js';
import { auth, requireUser, createDemoUser } from './auth.js';
import { memory } from './memory.js';
import { liveOrders } from './live.js';
import { mcpHandler } from './mcp.js';
import { genie, aiNotice } from './genie.js';
import { createGroup, updateGroup, setLimit, removeMember, leaveGroup, invite, joinGroup } from './group.js';

const app = express();
app.use(express.json());
app.use(express.static('public')); // serves the web page
app.use('/api', auth);
app.use('/api/genie', genie); // Genie chat
app.use('/api/memory', memory); // what Genie remembers

// MCP endpoint for Claude, ChatGPT, Cursor and Genie. Bearer token = one user
app.post('/mcp', requireUser, mcpHandler);
app.all('/mcp', (req, res) => res.status(405).json({ error: 'Use POST' }));

// Order status changes are pushed to the page as they happen
app.get('/api/orders/live', requireUser, (req, res) => liveOrders(req.user, res));

// Diet and allergies come from the saved profile, not from the request
app.get('/api/search', requireUser, (req, res) => {
  const { city, diet, allergens } = req.user;
  const { q = '', cuisine = '', veg, maxPrice, minRating, maxEta } = req.query;
  res.json(searchDishes({ city, diet, allergens, q: String(q), cuisine: String(cuisine), vegOnly: veg === 'true' || veg === '1',
    maxPrice: Number(maxPrice) || Infinity, minRating: Number(minRating) || 0, maxEtaMinutes: Number(maxEta) || Infinity }));
});

app.get('/api/restaurants', requireUser, (req, res) => res.json(restaurantsIn(req.user.city)));

app.get('/api/restaurants/:id/menu', requireUser, (req, res) => {
  const menu = menuFor(req.params.id, req.user);
  if (!menu) return res.status(404).json({ error: 'Restaurant not found in your city' });
  res.json(menu);
});

// Cart. The user comes from the token, so nobody can reach another person's cart
app.get('/api/cart', requireUser, async (req, res) => res.json(await viewCart(req.user)));
app.post('/api/cart/items', requireUser, async (req, res) => res.json(await addItem(req.user, req.body)));
app.patch('/api/cart/items/:dishId', requireUser, async (req, res) =>
  res.json(await setQuantity(req.user, req.params.dishId, req.body?.quantity, req.body?.memberId)));
app.delete('/api/cart/items/:dishId', requireUser, async (req, res) =>
  res.json(await removeItem(req.user, req.params.dishId, req.query.memberId)));
app.delete('/api/cart', requireUser, async (req, res) => res.json(await clearCart(req.user)));

// Group orders: share the cart with a link
app.get('/api/group/invite/:code', requireUser, async (req, res) => res.json(await invite(req.user, req.params.code)));
app.post('/api/group/join', requireUser, async (req, res) => res.json(await joinGroup(req.user, req.body?.code)));
app.post('/api/group', requireUser, async (req, res) => res.json(await createGroup(req.user, req.body)));
app.patch('/api/group', requireUser, async (req, res) => res.json(await updateGroup(req.user, req.body)));
app.delete('/api/group', requireUser, async (req, res) => res.json(await leaveGroup(req.user)));
app.patch('/api/group/members/:id', requireUser, async (req, res) =>
  res.json(await setLimit(req.user, req.params.id, req.body?.limit)));
app.delete('/api/group/members/:id', requireUser, async (req, res) => res.json(await removeMember(req.user, req.params.id)));

// Shows the bill and gives a confirmation id. No order is placed here
app.post('/api/orders/preview', requireUser, async (req, res) => res.json(await previewOrder(req.user, req.body)));

app.post('/api/orders', requireUser, async (req, res) => res.json(await placeOrder(req.user, req.body)));

app.get('/api/orders', requireUser, async (req, res) => res.json(await listOrders(req.user)));
app.get('/api/orders/:id', requireUser, async (req, res) => res.json(await trackOrder(req.user, req.params.id)));
app.post('/api/orders/:id/cancel', requireUser, async (req, res) => res.json(await cancelOrder(req.user, req.params.id)));
app.post('/api/orders/:id/delivered', requireUser, async (req, res) => res.json(await deliverOrder(req.user, req.params.id)));

app.get('/api/addresses', requireUser, async (req, res) => res.json(await listAddresses(req.user)));
app.post('/api/addresses', requireUser, async (req, res) => res.json(await addAddress(req.user, req.body?.text)));
app.delete('/api/addresses/:id', requireUser, async (req, res) => res.json(await removeAddress(req.user, req.params.id)));
app.post('/api/addresses/:id/default', requireUser, async (req, res) => res.json(await makeDefault(req.user, req.params.id)));

// If anything breaks, log it and send a short message
app.use((err, req, res, next) => {
  if (err instanceof CartError)
    return res.status(err.status).json({ error: err.message, code: err.code });
  console.error(err.message);
  res.status(500).json({ error: 'Something went wrong, please try again' });
});

await setup();
await createDemoUser();
const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Open http://localhost:${port}\n${aiNotice()}`));
