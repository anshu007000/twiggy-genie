// Checks the app that is online, the way the judges' tests will use it: the token, the search, and all 8 MCP tools.
//   node check-live.js https://your-app.onrender.com
// It makes one throw-away user, places one order and cancels it again.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const base = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
};
const post = (path, body, token) => fetch(`${base}${path}`, { method: 'POST',
  headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) }, body: JSON.stringify(body) });

console.log(`Checking ${base} (a sleeping free server can take a minute to wake)`);
try {
  const made = await post('/api/eval/token', { diet: 'veg', allergens: ['peanut'], city: 'Pune', budget: 500 });
  const { token } = await made.json();
  check('POST /api/eval/token gives a token', made.ok && Boolean(token), `status ${made.status}`);
  const search = await (await fetch(`${base}/api/search?veg=true&minRating=4&maxPrice=300`, { headers: { Authorization: `Bearer ${token}` } })).json();
  check('search with filters', Array.isArray(search) && search.length > 0 && search.every((d) => d.price <= 300 && d.rating >= 4), `${search.length} dishes`);
  check('/mcp refuses a request with no token', (await post('/mcp', {})).status === 401);

  const mcp = new Client({ name: 'check', version: '1.0.0' });
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  const names = (await mcp.listTools()).tools.map((t) => t.name);
  const wanted = ['search_restaurants', 'get_menu', 'add_to_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order'];
  check('all 8 MCP tools are listed', wanted.every((n) => names.includes(n)), `${names.length} tools`);

  const use = async (name, args = {}) => {
    const result = await mcp.callTool({ name, arguments: args });
    return { ok: !result.isError, data: result.structuredContent, text: result.content?.[0]?.text ?? '' };
  };
  const found = await use('search_restaurants', { maxPrice: 300 });
  check('search_restaurants', found.ok && found.data.count > 0);
  const shop = found.data.restaurants[0];
  check('get_menu', (await use('get_menu', { restaurantId: shop.id })).ok, shop.name);
  check('add_to_cart', (await use('add_to_cart', { restaurantId: shop.id, dishId: shop.topDishes[0].id, quantity: 1 })).ok, shop.topDishes[0].name);
  check('view_cart', (await use('view_cart')).data?.items?.length === 1);
  const bill = await use('preview_order');
  check('preview_order gives a confirmation id', bill.ok && Boolean(bill.data.confirmationId), `total Rs ${bill.data?.total}`);
  const fake = await use('place_order', { confirmationId: 'made-up-id' });
  check('place_order refuses a made-up confirmation id', !fake.ok, fake.text.slice(0, 60));
  const order = await use('place_order', { confirmationId: bill.data.confirmationId, confirmOverBudget: true });
  check('place_order with the real id', order.ok, order.data?.status ?? order.text);
  check('the same id cannot be used twice', !(await use('place_order', { confirmationId: bill.data.confirmationId })).ok);
  check('track_order', (await use('track_order', { orderId: order.data.orderId })).ok);
  check('cancel_order', (await use('cancel_order', { orderId: order.data.orderId })).data?.status === 'CANCELLED');
  await mcp.close();
} catch (e) {
  check('the check ran to the end', false, e.message.slice(0, 200));
}
console.log(failed ? `\n${failed} problem(s)` : '\nEverything works.');
process.exit(failed ? 1 : 0);
