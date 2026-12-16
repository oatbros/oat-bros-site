// Postgres access. Production: Neon (Vercel Marketplace → Neon, sets DATABASE_URL).
// Tests/dev: an injected PGlite instance. Both expose query(text, params) -> { rows }.

import { SEED_MENU, SEED_SETTINGS } from './_catering-seed.mjs';
import { COUNTED_STATUSES } from './_catering-rules.mjs';

let adapter = null;
let ready = null;

/** Dev/test hook: inject an adapter { query(text, params), tx(fn) }. */
export function setDb(a) { adapter = a; ready = null; }

async function neonAdapter() {
  const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
  if (!url) throw Object.assign(new Error('DATABASE_URL is not configured'), { code: 'not_configured' });
  const { Pool, neonConfig } = await import('@neondatabase/serverless');
  if (globalThis.WebSocket) neonConfig.webSocketConstructor = globalThis.WebSocket;
  const pool = new Pool({ connectionString: url });
  return {
    query: (text, params) => pool.query(text, params),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn({ query: (t, p) => client.query(t, p) });
        await client.query('COMMIT');
        return out;
      } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
      finally { client.release(); }
    },
  };
}

const SCHEMA = `
create table if not exists catering_settings (id int primary key, data jsonb not null, updated_at timestamptz not null default now());
create table if not exists catering_menu (id int primary key, data jsonb not null, updated_at timestamptz not null default now());
create table if not exists catering_orders (
  id bigserial primary key,
  ref text unique not null,
  idempotency_key text unique,
  status text not null,
  location_id text not null,
  mode text not null,
  fulfil_date date not null,
  slot_start text not null,
  slot_end text not null,
  slot_start_utc timestamptz not null,
  customer jsonb not null,
  address jsonb,
  zone_id text,
  instructions text,
  dietary_notes text,
  lines jsonb not null,
  units int not null,
  subtotal_cents int not null,
  delivery_cents int not null,
  total_cents int not null,
  gst_cents int not null,
  stripe_session_id text unique,
  stripe_payment_intent text,
  checkout_url text,
  billing jsonb,
  checkout_expires_at timestamptz,
  paid_at timestamptz,
  emails_sent_at timestamptz,
  email_error text,
  history jsonb not null default '[]',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists catering_orders_loc_date on catering_orders (location_id, fulfil_date);
create index if not exists catering_orders_status on catering_orders (status);
create table if not exists catering_login_attempts (ip text not null, at timestamptz not null default now());
create table if not exists catering_webhook_events (id text primary key, at timestamptz not null default now());
`;

export async function db() {
  if (!adapter) adapter = await neonAdapter();
  if (!ready) {
    ready = (async () => {
      for (const stmt of SCHEMA.split(';').map((s) => s.trim()).filter(Boolean)) await adapter.query(stmt);
      await adapter.query('insert into catering_settings (id, data) values (1, $1) on conflict (id) do nothing', [JSON.stringify(SEED_SETTINGS)]);
      await adapter.query('insert into catering_menu (id, data) values (1, $1) on conflict (id) do nothing', [JSON.stringify(SEED_MENU)]);
    })().catch((e) => { ready = null; throw e; });
  }
  await ready;
  return adapter;
}

const parse = (v) => (typeof v === 'string' ? JSON.parse(v) : v);

export async function getSettings() {
  const d = await db();
  const { rows } = await d.query('select data from catering_settings where id = 1');
  return parse(rows[0].data);
}
export async function getMenu() {
  const d = await db();
  const { rows } = await d.query('select data from catering_menu where id = 1');
  return parse(rows[0].data);
}
export async function saveSettings(data) {
  const d = await db();
  await d.query('update catering_settings set data = $1, updated_at = now() where id = 1', [JSON.stringify(data)]);
}
export async function saveMenu(data) {
  const d = await db();
  await d.query('update catering_menu set data = $1, updated_at = now() where id = 1', [JSON.stringify(data)]);
}

/** Slot/day usage for capacity checks. Pending checkouts count until they expire. */
export async function getUsage(q, locationId, mode, fromDate, toDate, excludeOrderId = null) {
  const { rows } = await q.query(
    `select to_char(fulfil_date, 'YYYY-MM-DD') as date, slot_start, count(*)::int as orders, coalesce(sum(units),0)::int as units
       from catering_orders
      where location_id = $1 and fulfil_date between $2 and $3
        and status = any($4)
        and (status <> 'pending_payment' or checkout_expires_at > now())
        and ($5::bigint is null or id <> $5)
      group by 1, 2`,
    [locationId, fromDate, toDate, COUNTED_STATUSES, excludeOrderId],
  );
  // Capacity is shared across delivery and collection from the same kitchen.
  const usage = { slots: {}, days: {} };
  for (const r of rows) {
    usage.slots[`${r.date}|${r.slot_start}`] = { orders: r.orders, units: r.units };
    const d = (usage.days[r.date] ||= { orders: 0, units: 0 });
    d.orders += r.orders; d.units += r.units;
  }
  return usage;
}

export function rowToOrder(r) {
  if (!r) return null;
  const dateStr = r.fulfil_date instanceof Date ? r.fulfil_date.toISOString().slice(0, 10) : String(r.fulfil_date).slice(0, 10);
  return {
    id: Number(r.id), ref: r.ref, status: r.status, locationId: r.location_id, mode: r.mode,
    date: dateStr, slotStart: r.slot_start, slotEnd: r.slot_end,
    customer: parse(r.customer), address: parse(r.address), zoneId: r.zone_id,
    instructions: r.instructions, dietaryNotes: r.dietary_notes, lines: parse(r.lines), units: r.units,
    subtotalCents: r.subtotal_cents, deliveryCents: r.delivery_cents, totalCents: r.total_cents, gstCents: r.gst_cents,
    stripeSessionId: r.stripe_session_id, stripePaymentIntent: r.stripe_payment_intent, billing: parse(r.billing),
    checkoutExpiresAt: r.checkout_expires_at, paidAt: r.paid_at, emailsSentAt: r.emails_sent_at, emailError: r.email_error,
    history: parse(r.history) || [], createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
