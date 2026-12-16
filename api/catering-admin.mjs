// Admin API: /api/catering-admin?action={login|logout|me|orders|order|status|production|menu|settings|export|resend}
import { handle, send, readJson, queryOf, originOf, httpError, clean } from './_catering-http.mjs';
import { db, getMenu, getSettings, saveMenu, saveSettings, rowToOrder } from './_catering-db.mjs';
import { checkPassword, sessionCookie, clearCookie, requireAdmin, throttle, isAuthed } from './_catering-auth.mjs';
import { validateMenuDoc, validateSettingsDoc } from './_catering-rules.mjs';
import { isValidDateStr, todayNZ, addDays } from './_catering-time.mjs';
import { setStatus, sendOrderEmails, TEAM_STATUSES, STATUSES } from './_catering-orders.mjs';

const ACTIVE = ['paid', 'confirmed', 'preparing', 'ready', 'delivered', 'completed'];

async function listOrders(q) {
  const where = [];
  const params = [];
  const add = (sql, v) => { params.push(v); where.push(sql.replace('?', `$${params.length}`)); };
  const from = isValidDateStr(q.from) ? q.from : todayNZ();
  const to = isValidDateStr(q.to) ? q.to : addDays(from, 60);
  add('fulfil_date >= ?', from);
  add('fulfil_date <= ?', to);
  if (q.locationId) add('location_id = ?', clean(q.locationId, 40));
  if (q.status === 'active' || !q.status) add('status = any(?)', ACTIVE.filter((s) => s !== 'completed'));
  else if (q.status === 'all_paid') add('status = any(?)', ACTIVE);
  else if (q.status !== 'everything') add('status = ?', clean(q.status, 30));
  if (q.search) { params.push(`%${clean(q.search, 60).toLowerCase()}%`); where.push(`(lower(ref) like $${params.length} or lower(customer->>'name') like $${params.length} or lower(customer->>'company') like $${params.length} or lower(customer->>'email') like $${params.length})`); }
  const d = await db();
  const { rows } = await d.query(`select * from catering_orders where ${where.join(' and ')} order by fulfil_date, slot_start, id limit 1000`, params);
  return rows.map(rowToOrder);
}

const csvCell = (v) => {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // neutralise spreadsheet formulas
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const actions = {
  async login(req, res) {
    if (req.method !== 'POST') throw httpError(405, 'method', 'POST only');
    const d = await db();
    const recordFailure = await throttle(d, req);
    const { password } = await readJson(req);
    if (!checkPassword(password)) { await recordFailure(); throw httpError(401, 'bad_password', 'Incorrect password.'); }
    send(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(req) });
  },
  async logout(req, res) { send(res, 200, { ok: true }, { 'Set-Cookie': clearCookie() }); },
  async me(req, res) { send(res, 200, { authed: isAuthed(req) }); },

  async orders(req, res) {
    requireAdmin(req);
    const orders = await listOrders(queryOf(req));
    send(res, 200, { orders, statuses: STATUSES, teamStatuses: TEAM_STATUSES });
  },

  async order(req, res) {
    requireAdmin(req);
    const d = await db();
    const ref = clean(queryOf(req).ref, 20);
    const o = rowToOrder((await d.query('select * from catering_orders where ref = $1', [ref])).rows[0]);
    if (!o) throw httpError(404, 'not_found', 'Order not found.');
    send(res, 200, { order: o });
  },

  async status(req, res) {
    requireAdmin(req);
    const { ref, status, note } = await readJson(req);
    if (!TEAM_STATUSES.includes(status)) throw httpError(400, 'bad_status', 'Unknown status.');
    const d = await db();
    const { rows } = await d.query('select id, status from catering_orders where ref = $1', [clean(ref, 20)]);
    if (!rows[0]) throw httpError(404, 'not_found', 'Order not found.');
    if (['pending_payment', 'abandoned', 'payment_failed'].includes(rows[0].status)) throw httpError(409, 'unpaid', 'Unpaid orders can’t be moved into fulfilment.');
    const order = await setStatus(rows[0].id, status, 'team', clean(note, 300) || undefined);
    send(res, 200, { order });
  },

  // Aggregated kitchen quantities for a day (and optional location).
  async production(req, res) {
    requireAdmin(req);
    const q = queryOf(req);
    const date = isValidDateStr(q.date) ? q.date : todayNZ();
    const orders = await listOrders({ from: date, to: date, locationId: q.locationId, status: 'all_paid' });
    const items = new Map();
    for (const o of orders.filter((x) => x.status !== 'cancelled')) {
      for (const l of o.lines) {
        const optKey = l.options.map((x) => x.name).sort().join(', ');
        const key = `${l.productId}|${optKey}`;
        const it = items.get(key) || { productId: l.productId, name: l.name, options: optKey, qty: 0, units: 0, unitLabel: l.unitLabel, orders: new Set(), byLocation: {} };
        it.qty += l.qty; it.units += l.units; it.orders.add(o.ref);
        it.byLocation[o.locationId] = (it.byLocation[o.locationId] || 0) + l.qty;
        items.set(key, it);
      }
    }
    const list = [...items.values()].map((x) => ({ ...x, orders: [...x.orders] })).sort((a, b) => a.name.localeCompare(b.name) || a.options.localeCompare(b.options));
    const schedule = orders.map((o) => ({ ref: o.ref, status: o.status, locationId: o.locationId, mode: o.mode, slotStart: o.slotStart, slotEnd: o.slotEnd, name: o.customer.name, company: o.customer.company, units: o.units, dietaryNotes: o.dietaryNotes, suburb: o.address?.suburb || '' }));
    send(res, 200, { date, items: list, schedule, totals: { orders: orders.length, units: orders.reduce((s, o) => s + o.units, 0) } });
  },

  async menu(req, res) {
    requireAdmin(req);
    if (req.method === 'POST') {
      const { menu } = await readJson(req);
      const problems = validateMenuDoc(menu);
      if (problems.length) throw httpError(422, 'invalid_menu', problems.slice(0, 5).join(' '));
      await saveMenu(menu);
    }
    send(res, 200, { menu: await getMenu() });
  },

  async settings(req, res) {
    requireAdmin(req);
    if (req.method === 'POST') {
      const { settings } = await readJson(req);
      const problems = validateSettingsDoc(settings);
      if (problems.length) throw httpError(422, 'invalid_settings', problems.slice(0, 5).join(' '));
      await saveSettings(settings);
    }
    send(res, 200, { settings: await getSettings() });
  },

  async export(req, res) {
    requireAdmin(req);
    const orders = await listOrders(queryOf(req));
    const head = ['Ref', 'Status', 'Location', 'Mode', 'Date', 'Slot', 'Name', 'Company', 'Email', 'Phone', 'PO', 'Address', 'Postcode', 'Instructions', 'Dietary notes', 'Items', 'Portions', 'Subtotal', 'Delivery', 'Total', 'GST', 'Paid at', 'Created'];
    const rows = orders.map((o) => [o.ref, o.status, o.locationId, o.mode, o.date, `${o.slotStart}-${o.slotEnd}`, o.customer.name, o.customer.company, o.customer.email, o.customer.phone, o.customer.poNumber,
      o.address ? [o.address.line1, o.address.line2, o.address.suburb, o.address.city].filter(Boolean).join(', ') : '', o.address?.postcode || '', o.instructions, o.dietaryNotes,
      o.lines.map((l) => `${l.qty} x ${l.name}${l.options.length ? ' (' + l.options.map((x) => x.name).join(', ') + ')' : ''}`).join('; '), o.units,
      (o.subtotalCents / 100).toFixed(2), (o.deliveryCents / 100).toFixed(2), (o.totalCents / 100).toFixed(2), (o.gstCents / 100).toFixed(2),
      o.paidAt ? new Date(o.paidAt).toISOString() : '', new Date(o.createdAt).toISOString()]);
    const csv = '﻿' + [head, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="oatbros-catering-orders-${todayNZ()}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.end(csv);
  },

  async resend(req, res) {
    requireAdmin(req);
    const { ref } = await readJson(req);
    const d = await db();
    const { rows } = await d.query('select id from catering_orders where ref = $1', [clean(ref, 20)]);
    if (!rows[0]) throw httpError(404, 'not_found', 'Order not found.');
    send(res, 200, await sendOrderEmails(rows[0].id, originOf(req), { force: true }));
  },
};

export default handle(async (req, res) => {
  const action = queryOf(req).action;
  const fn = actions[action];
  if (!fn) throw httpError(404, 'not_found', 'Unknown endpoint.');
  res.setHeader('X-Robots-Tag', 'noindex');
  await fn(req, res);
});
