// Stripe webhook for catering orders. Point a Stripe webhook endpoint at
// https://www.oatbros.com/api/catering-webhook with events:
//   checkout.session.completed, checkout.session.async_payment_succeeded,
//   checkout.session.async_payment_failed, checkout.session.expired
import { handle, send, readRaw, originOf } from './_catering-http.mjs';
import { constructEvent } from './_catering-stripe.mjs';
import { db } from './_catering-db.mjs';
import { markPaidFromSession, abandonSession, findBySession, setStatus } from './_catering-orders.mjs';

export const config = { api: { bodyParser: false } }; // need the raw body for signature checks

export default handle(async (req, res) => {
  if (req.method !== 'POST') return send(res, 405, { error: 'method' });
  const raw = await readRaw(req);
  let event;
  try { event = constructEvent(raw, req.headers['stripe-signature']); }
  catch (e) {
    if (e.code === 'not_configured') throw e;
    return send(res, 400, { error: 'bad_signature' });
  }
  const session = event.data?.object;
  if (session?.object !== 'checkout.session' || session.metadata?.kind !== 'catering') return send(res, 200, { ignored: true });

  const d = await db();
  const fresh = await d.query('insert into catering_webhook_events (id) values ($1) on conflict do nothing returning id', [event.id]);
  if (!fresh.rows.length) return send(res, 200, { duplicate: true });

  try {
    switch (event.type) {
      case 'checkout.session.completed':
      case 'checkout.session.async_payment_succeeded':
        await markPaidFromSession(session, originOf(req));
        break;
      case 'checkout.session.async_payment_failed': {
        const o = await findBySession(session.id);
        if (o && o.status === 'pending_payment') await setStatus(o.id, 'payment_failed', 'stripe');
        break;
      }
      case 'checkout.session.expired':
        await abandonSession(session.id, 'stripe');
        break;
      default: break;
    }
  } catch (e) {
    // Let Stripe retry: forget the event id so the retry is processed.
    await d.query('delete from catering_webhook_events where id = $1', [event.id]).catch(() => {});
    throw e;
  }
  send(res, 200, { received: true });
});
