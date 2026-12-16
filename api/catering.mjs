// Public catering API: /api/catering?action={menu|availability|quote|checkout|order|cancel}
import { handle, send, readJson, queryOf, originOf, httpError, clean } from './_catering-http.mjs';
import { db, getMenu, getSettings, getUsage } from './_catering-db.mjs';
import { availability, getLocation, publicSettings } from './_catering-rules.mjs';
import { todayNZ, addDays } from './_catering-time.mjs';
import { quote, createCheckout, findBySession, markPaidFromSession, publicOrder, setStatus } from './_catering-orders.mjs';
import { getStripe } from './_catering-stripe.mjs';

const actions = {
  async menu(req, res) {
    const [settings, menu] = await Promise.all([getSettings(), getMenu()]);
    const cats = menu.categories.filter((c) => c.active !== false);
    const products = menu.products
      .filter((p) => cats.some((c) => c.id === p.categoryId))
      .map(({ placeholder, ...p }) => p);
    send(res, 200, { settings: publicSettings(settings), categories: cats, products }, { 'Cache-Control': 'public, max-age=0, s-maxage=30, stale-while-revalidate=60' });
  },

  async availability(req, res) {
    const q = queryOf(req);
    const settings = await getSettings();
    const location = getLocation(settings, q.locationId);
    if (!location) throw httpError(400, 'bad_location', 'Unknown location.');
    const mode = q.mode === 'delivery' ? 'delivery' : 'collection';
    const units = Math.max(0, Math.min(5000, parseInt(q.units, 10) || 0));
    const days = settings.maxDaysAhead || 60;
    const from = todayNZ();
    const usage = await getUsage(await db(), location.id, mode, from, addDays(from, days));
    const dates = availability({ settings, location, mode, usage, days, extraUnits: units });
    send(res, 200, {
      locationId: location.id, mode, enabled: !!location[mode]?.enabled,
      dates: dates.map((d) => ({ date: d.date, available: d.available, slots: d.slots.map((s) => ({ start: s.start, end: s.end, available: s.available, reason: s.reason })) })),
    });
  },

  async quote(req, res) {
    if (req.method !== 'POST') throw httpError(405, 'method', 'POST only');
    send(res, 200, await quote(await readJson(req)));
  },

  async checkout(req, res) {
    if (req.method !== 'POST') throw httpError(405, 'method', 'POST only');
    send(res, 200, await createCheckout(await readJson(req), originOf(req)));
  },

  // Confirmation page lookup. Requires the Stripe session id (unguessable) so order details stay private.
  async order(req, res) {
    const sid = clean(queryOf(req).session_id, 200);
    if (!/^cs_[A-Za-z0-9_]+$/.test(sid)) throw httpError(400, 'bad_request', 'Missing session.');
    let order = await findBySession(sid);
    if (!order) throw httpError(404, 'not_found', 'Order not found.');
    if (order.status === 'pending_payment') {
      // Webhook may lag a few seconds; confirm server-side with Stripe (never trust the redirect alone).
      const session = await getStripe().checkout.sessions.retrieve(sid);
      const r = await markPaidFromSession(session, originOf(req));
      if (r.order) order = r.order;
    }
    send(res, 200, { order: publicOrder(order, await getSettings()) });
  },

  async cancel(req, res) {
    if (req.method !== 'POST') throw httpError(405, 'method', 'POST only');
    const body = await readJson(req);
    const d = await db();
    const { rows } = await d.query('select id, status, stripe_session_id from catering_orders where ref = $1 and idempotency_key = $2', [clean(body.ref, 20), clean(body.idempotencyKey, 80)]);
    const row = rows[0];
    if (row && row.status === 'pending_payment') {
      if (row.stripe_session_id) await getStripe().checkout.sessions.expire(row.stripe_session_id).catch(() => {});
      await setStatus(row.id, 'abandoned', 'customer', 'Customer returned from payment page');
    }
    send(res, 200, { ok: true });
  },
};

export default handle(async (req, res) => {
  const action = queryOf(req).action;
  const fn = actions[action];
  if (!fn) throw httpError(404, 'not_found', 'Unknown endpoint.');
  await fn(req, res);
});
