// Order lifecycle: quote → create (hold slot) → Stripe Checkout → paid (webhook) → fulfilment statuses.

import crypto from 'node:crypto';
import { db, getMenu, getSettings, getUsage, rowToOrder } from './_catering-db.mjs';
import { priceCart, validateFulfilment, totals, getLocation, RuleError, findZone, normaliseAddress } from './_catering-rules.mjs';
import { todayNZ, addDays } from './_catering-time.mjs';
import { getStripe } from './_catering-stripe.mjs';
import { sendEmail, customerEmail, teamEmail, prettyDate, prettyTime } from './_catering-email.mjs';
import { clean, cleanMultiline, httpError } from './_catering-http.mjs';

export const STATUSES = ['pending_payment', 'paid', 'confirmed', 'preparing', 'ready', 'delivered', 'completed', 'cancelled', 'abandoned', 'payment_failed'];
export const TEAM_STATUSES = ['paid', 'confirmed', 'preparing', 'ready', 'delivered', 'completed', 'cancelled'];

const REF_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export function newRef() {
  const bytes = crypto.randomBytes(6);
  return 'OB-' + Array.from(bytes, (b) => REF_ALPHABET[b % REF_ALPHABET.length]).join('');
}

const ruleToHttp = (e) => (e instanceof RuleError ? httpError(422, e.code, e.message) : e);

/** Price a basket + fulfilment without creating anything. Returns errors instead of throwing. */
export async function quote({ cart, fulfilment }, now = new Date()) {
  const [settings, menu, d] = await Promise.all([getSettings(), getMenu(), db()]);
  const location = getLocation(settings, fulfilment?.locationId);
  const priced = priceCart(cart, menu, location?.id);
  let zone = null, fulfilmentError = null, slotOk = false;
  if (location) {
    try {
      const date = fulfilment?.date || todayNZ(now);
      const usage = await getUsage(d, location.id, fulfilment.mode, date, date);
      const v = validateFulfilment({ settings, fulfilment, usage, units: priced.units, now });
      zone = v.zone; slotOk = true;
    } catch (e) {
      if (!(e instanceof RuleError)) throw e;
      fulfilmentError = { code: e.code, message: e.message, field: e.field };
      if (fulfilment?.mode === 'delivery') zone = findZone(location, normaliseAddress(fulfilment.address).postcode);
    }
  } else fulfilmentError = { code: 'bad_location', message: 'Choose a location.', field: 'locationId' };
  const t = totals(settings, priced, location, fulfilment?.mode, zone);
  const minimumError = location && t.belowMinimum
    ? { code: 'below_minimum', message: `${fulfilment.mode === 'delivery' ? 'Delivery' : 'Collection'} orders from ${location.name} have a $${(t.minimumCents / 100).toFixed(0)} minimum.` } : null;
  return { lines: priced.lines, itemErrors: priced.errors, fulfilmentError, minimumError, ...t, zone: zone ? { id: zone.id, name: zone.name } : null, ok: !priced.errors.length && slotOk && !minimumError };
}

export function validateCustomer(c = {}) {
  const out = {
    name: clean(c.name, 100), company: clean(c.company, 120), email: clean(c.email, 160).toLowerCase(),
    phone: clean(c.phone, 30), poNumber: clean(c.poNumber, 60), billingName: clean(c.billingName, 120),
  };
  if (out.name.length < 2) throw httpError(422, 'bad_customer', 'Enter your full name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(out.email)) throw httpError(422, 'bad_customer', 'Enter a valid email address.');
  const digits = out.phone.replace(/[^\d]/g, '');
  if (digits.length < 7 || digits.length > 15) throw httpError(422, 'bad_customer', 'Enter a valid phone number.');
  return out;
}

/** Create a pending order (slot held) and a Stripe Checkout Session. */
export async function createCheckout(body, origin, now = new Date()) {
  const idem = clean(body.idempotencyKey, 80);
  if (!/^[A-Za-z0-9_-]{16,80}$/.test(idem)) throw httpError(400, 'bad_request', 'Missing checkout key. Refresh and try again.');
  if (body.acceptTerms !== true) throw httpError(422, 'terms', 'Please accept the catering terms.');
  const customer = validateCustomer(body.customer);
  const instructions = cleanMultiline(body.instructions, 500);
  const dietaryNotes = cleanMultiline(body.dietaryNotes, 1000);
  const d = await db();

  // Duplicate submission (double click, retry, back button): return the existing session.
  const existing = rowToOrder((await d.query('select * from catering_orders where idempotency_key = $1', [idem])).rows[0]);
  if (existing) {
    if (existing.status === 'pending_payment' && new Date(existing.checkoutExpiresAt) > now) {
      const { rows } = await d.query('select checkout_url from catering_orders where id = $1', [existing.id]);
      if (rows[0].checkout_url) return { url: rows[0].checkout_url, ref: existing.ref, duplicate: true };
      throw httpError(409, 'checkout_in_progress', 'Your checkout is still starting. Please wait a moment and try again.');
    }
    if (['paid', 'confirmed', 'preparing', 'ready', 'delivered', 'completed'].includes(existing.status)) {
      return { alreadyPaid: true, ref: existing.ref, url: `${origin}/catering-confirmation.html?ref=${existing.ref}&session_id=${existing.stripeSessionId}` };
    }
    throw httpError(409, 'checkout_expired', 'That checkout expired. Please try again.');
  }

  const [settings, menu] = await Promise.all([getSettings(), getMenu()]);
  const holdMinutes = Math.max(30, settings.checkoutHoldMinutes || 30); // Stripe minimum is 30
  const sessionExpires = Math.floor(now.getTime() / 1000) + holdMinutes * 60 + 60;

  let order;
  try {
    order = await d.tx(async (q) => {
      const f = body.fulfilment || {};
      // Serialise bookings per location/day so two customers can't take the last slot.
      await q.query('select pg_advisory_xact_lock(hashtext($1))', [`catering:${f.locationId}:${f.date}`]);
      const location = getLocation(settings, f.locationId);
      const priced = priceCart(body.cart, menu, location?.id);
      if (priced.errors.length) throw httpError(422, 'cart_invalid', priced.errors[0].message);
      const usage = location ? await getUsage(q, location.id, f.mode, f.date, f.date) : null;
      const v = validateFulfilment({ settings, fulfilment: f, usage, units: priced.units, now });
      const t = totals(settings, priced, v.location, v.mode, v.zone);
      if (t.belowMinimum) throw httpError(422, 'below_minimum', `The minimum for ${v.mode} from ${v.location.name} is $${(t.minimumCents / 100).toFixed(0)}.`);
      if (t.totalCents < 50) throw httpError(422, 'too_small', 'Order total is too small.');

      for (let attempt = 0; attempt < 5; attempt++) {
        const ref = newRef();
        const { rows } = await q.query(
          `insert into catering_orders (ref, idempotency_key, status, location_id, mode, fulfil_date, slot_start, slot_end, slot_start_utc,
             customer, address, zone_id, instructions, dietary_notes, lines, units, subtotal_cents, delivery_cents, total_cents, gst_cents,
             checkout_expires_at, history)
           values ($1,$2,'pending_payment',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19, to_timestamp($20), $21)
           on conflict (ref) do nothing returning *`,
          [ref, idem, v.location.id, v.mode, v.date, v.slot.start, v.slot.end, v.slotStartUtc.toISOString(),
            JSON.stringify(customer), v.address ? JSON.stringify(v.address) : null, v.zone?.id || null, instructions, dietaryNotes,
            JSON.stringify(priced.lines), priced.units, t.subtotalCents, t.deliveryCents, t.totalCents, t.gstCents,
            sessionExpires + 120, JSON.stringify([{ at: now.toISOString(), status: 'pending_payment', by: 'customer' }])],
        );
        if (rows[0]) return rowToOrder(rows[0]);
      }
      throw new Error('Could not allocate order reference');
    });
  } catch (e) { throw ruleToHttp(e); }

  const location = getLocation(settings, order.locationId);
  const lineItems = order.lines.map((l) => ({
    quantity: l.qty,
    price_data: {
      currency: 'nzd', unit_amount: l.unitCents,
      product_data: { name: l.name, ...(l.options.length ? { description: l.options.map((o) => o.name).join(', ').slice(0, 300) } : {}) },
    },
  }));
  if (order.deliveryCents > 0) {
    lineItems.push({ quantity: 1, price_data: { currency: 'nzd', unit_amount: order.deliveryCents, product_data: { name: `Delivery (${location.name})` } } });
  }
  const when = `${prettyDate(order.date)} ${prettyTime(order.slotStart)}–${prettyTime(order.slotEnd)}`;

  try {
    const session = await getStripe().checkout.sessions.create({
      mode: 'payment',
      line_items: lineItems,
      customer_email: customer.email,
      billing_address_collection: 'required',
      client_reference_id: order.ref,
      metadata: { kind: 'catering', order_ref: order.ref, order_id: String(order.id) },
      payment_intent_data: {
        metadata: { kind: 'catering', order_ref: order.ref },
        description: `Oat Bros catering ${order.ref}: ${order.mode} ${when}`,
      },
      custom_text: { submit: { message: `${order.mode === 'delivery' ? 'Delivery' : 'Collection'} ${when} · ${location.name}. Prices include GST.` } },
      expires_at: sessionExpires,
      success_url: `${origin}/catering-confirmation.html?ref=${order.ref}&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/catering.html?checkout=cancelled&ref=${order.ref}`,
    }, { idempotencyKey: `catering-${order.ref}` });
    await d.query('update catering_orders set stripe_session_id = $1, checkout_url = $2, updated_at = now() where id = $3', [session.id, session.url, order.id]);
    return { url: session.url, ref: order.ref };
  } catch (e) {
    await setStatus(order.id, 'payment_failed', 'system', 'Could not start Stripe Checkout');
    if (e.code === 'not_configured') throw e;
    console.error('[catering] stripe create failed', e.message);
    throw httpError(502, 'payment_unavailable', 'We couldn’t start the payment. Please try again in a moment.');
  }
}

export async function setStatus(id, status, by, note) {
  const d = await db();
  const entry = JSON.stringify([{ at: new Date().toISOString(), status, by, ...(note ? { note } : {}) }]);
  const { rows } = await d.query(
    'update catering_orders set status = $1, history = history || $2::jsonb, updated_at = now() where id = $3 returning *', [status, entry, id]);
  return rowToOrder(rows[0]);
}

export async function findBySession(sessionId) {
  const d = await db();
  return rowToOrder((await d.query('select * from catering_orders where stripe_session_id = $1', [sessionId])).rows[0]);
}

/** Called from the webhook (and the confirmation page as a fallback). Idempotent. */
export async function markPaidFromSession(session, origin) {
  if (session?.metadata?.kind && session.metadata.kind !== 'catering') return { ignored: true };
  const d = await db();
  let order = await findBySession(session.id);
  if (!order && session.metadata?.order_ref) {
    order = rowToOrder((await d.query('select * from catering_orders where ref = $1', [session.metadata.order_ref])).rows[0]);
  }
  if (!order) return { ignored: true };
  if (session.payment_status !== 'paid') return { order, pending: true };
  if (session.amount_total !== order.totalCents || String(session.currency).toLowerCase() !== 'nzd') {
    console.error('[catering] amount mismatch', order.ref, session.amount_total, order.totalCents);
    await setStatus(order.id, order.status, 'system', `Amount mismatch: Stripe ${session.amount_total} vs order ${order.totalCents}. Check manually.`);
    return { order, mismatch: true };
  }
  if (['pending_payment', 'abandoned', 'payment_failed'].includes(order.status)) {
    const late = order.status !== 'pending_payment';
    const billing = session.customer_details ? { name: session.customer_details.name, address: session.customer_details.address, email: session.customer_details.email } : null;
    const entry = JSON.stringify([{ at: new Date().toISOString(), status: 'paid', by: 'stripe', ...(late ? { note: 'Paid after the slot hold lapsed. Check capacity.' } : {}) }]);
    const { rows } = await d.query(
      `update catering_orders set status = 'paid', paid_at = now(), stripe_payment_intent = $1, billing = $2, history = history || $3::jsonb, updated_at = now()
        where id = $4 and status in ('pending_payment','abandoned','payment_failed') returning *`,
      [typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id || null, billing ? JSON.stringify(billing) : null, entry, order.id]);
    if (rows[0]) order = rowToOrder(rows[0]);
  }
  await sendOrderEmails(order.id, origin);
  return { order: await getOrder(order.id) };
}

export async function getOrder(id) {
  const d = await db();
  return rowToOrder((await d.query('select * from catering_orders where id = $1', [id])).rows[0]);
}

/** Sends customer + team emails exactly once (claimed atomically). */
export async function sendOrderEmails(orderId, origin, { force = false } = {}) {
  const d = await db();
  const { rows } = await d.query(
    `update catering_orders set emails_sent_at = now(), email_error = null where id = $1 and ($2 or emails_sent_at is null)
       and status not in ('pending_payment','abandoned','payment_failed') returning *`, [orderId, force]);
  if (!rows[0]) return { skipped: true };
  const order = rowToOrder(rows[0]);
  const settings = await getSettings();
  const location = settings.locations.find((l) => l.id === order.locationId);
  const errors = [];
  try { await sendEmail({ to: [order.customer.email], replyTo: location?.notifyEmails?.[0], ...customerEmail(order, location) }); }
  catch (e) { errors.push(`customer: ${e.message}`); }
  try {
    const to = location?.notifyEmails?.length ? location.notifyEmails : [];
    if (to.length) await sendEmail({ to, replyTo: order.customer.email, ...teamEmail(order, location, origin ? `${origin}/catering-admin.html#order=${order.ref}` : null) });
  } catch (e) { errors.push(`team: ${e.message}`); }
  if (errors.length) {
    console.error('[catering] email failed', order.ref, errors);
    await d.query('update catering_orders set email_error = $1 where id = $2', [errors.join(' | ').slice(0, 500), order.id]);
  }
  return { sent: !errors.length, errors };
}

export async function abandonSession(sessionId, by = 'stripe') {
  const order = await findBySession(sessionId);
  if (order && order.status === 'pending_payment') return setStatus(order.id, 'abandoned', by, 'Checkout expired or cancelled');
  return order;
}

/** What the customer-facing confirmation page may see. */
export function publicOrder(order, settings) {
  const location = settings.locations.find((l) => l.id === order.locationId);
  return {
    ref: order.ref, status: order.status, mode: order.mode, date: order.date, slotStart: order.slotStart, slotEnd: order.slotEnd,
    location: location ? { name: location.name, storeName: location.storeName, pickupPoint: location.collection?.pickupPoint, address: location.address } : null,
    address: order.address, instructions: order.instructions, dietaryNotes: order.dietaryNotes,
    customer: { name: order.customer.name, email: order.customer.email, company: order.customer.company },
    lines: order.lines.map((l) => ({ name: l.name, qty: l.qty, lineCents: l.lineCents, options: l.options.map((o) => o.name), note: l.note })),
    subtotalCents: order.subtotalCents, deliveryCents: order.deliveryCents, totalCents: order.totalCents, gstCents: order.gstCents,
  };
}

export { todayNZ, addDays };
