// Live order tracking: the server keeps one connection open and pushes each status change to the chat
import { listOrders } from './order.js';

const DONE = ['CANCELLED', 'DELIVERED'];

export async function liveOrders(user, res, everyMs = 5000) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', 'X-Accel-Buffering': 'no' });
  const seen = new Map();
  let timer;
  let closed = false;
  res.on('close', () => { closed = true; clearTimeout(timer); });
  const tick = async () => {
    try {
      const orders = await listOrders(user);
      if (closed) return;
      for (const order of orders) {
        if (seen.get(order.orderId) === order.status) continue;
        seen.set(order.orderId, order.status);
        res.write(`data: ${JSON.stringify({ orderId: order.orderId, status: order.status,
          from: [...new Set(order.items.map((i) => i.restaurant))].join(', ') })}\n\n`);
      }
      // nothing left on the way: close, and the page connects again after the next order
      if (orders.every((o) => DONE.includes(o.status))) return res.end();
      timer = setTimeout(tick, everyMs);
    } catch (e) {
      console.error('Live tracking stopped:', e.message);
      res.end();
    }
  };
  await tick();
}
