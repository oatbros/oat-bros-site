// Stripe access via the REST API with fetch, matching the site's existing /api/checkout.js
// (no Stripe SDK dependency). Uses the same STRIPE_SECRET_KEY.
// Webhooks are verified with STRIPE_CATERING_WEBHOOK_SECRET using Stripe's documented
// v1 HMAC-SHA256 scheme with a 5-minute timestamp tolerance.

import crypto from 'node:crypto';

let client = null;

/** Dev/test hook to inject a Stripe-compatible client. */
export function setStripe(c) { client = c; }

/** Flatten nested params into Stripe's form encoding: a[b][0][c]=v */
export function formEncode(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((item, i) => (typeof item === 'object' ? formEncode(item, `${key}[${i}]`, out) : out.append(`${key}[${i}]`, String(item))));
    else if (typeof v === 'object') formEncode(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}

function restClient(key) {
  async function call(method, path, params, idempotencyKey) {
    const headers = { Authorization: `Bearer ${key}` };
    if (params) headers['Content-Type'] = 'application/x-www-form-urlencoded';
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    const r = await fetch(`https://api.stripe.com/v1${path}`, { method, headers, body: params ? formEncode(params).toString() : undefined });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(data?.error?.message || `Stripe ${r.status}`), { stripeStatus: r.status });
    return data;
  }
  return {
    checkout: {
      sessions: {
        create: (params, opts = {}) => call('POST', '/checkout/sessions', params, opts.idempotencyKey),
        retrieve: (id) => call('GET', `/checkout/sessions/${encodeURIComponent(id)}`),
        expire: (id) => call('POST', `/checkout/sessions/${encodeURIComponent(id)}/expire`, {}),
      },
    },
  };
}

export function getStripe() {
  if (client) return client;
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) throw Object.assign(new Error('STRIPE_SECRET_KEY is not configured'), { code: 'not_configured' });
  if (key.startsWith('sk_live_') && process.env.CATERING_ALLOW_LIVE_PAYMENTS !== 'true') {
    // Guard rail: catering stays in test mode until the team explicitly enables live payments.
    throw Object.assign(new Error('Live Stripe key present but CATERING_ALLOW_LIVE_PAYMENTS is not "true"'), { code: 'not_configured' });
  }
  client = restClient(key);
  return client;
}

export function webhookSecret() {
  const s = process.env.STRIPE_CATERING_WEBHOOK_SECRET;
  if (!s) throw Object.assign(new Error('STRIPE_CATERING_WEBHOOK_SECRET is not configured'), { code: 'not_configured' });
  return s;
}

export function signPayload(payload, secret, timestamp = Math.floor(Date.now() / 1000)) {
  const sig = crypto.createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex');
  return `t=${timestamp},v1=${sig}`;
}

/** Verify a Stripe-Signature header and return the parsed event. Throws on failure. */
export function constructEvent(rawBody, header, toleranceSec = 300) {
  const secret = webhookSecret();
  const payload = Buffer.isBuffer(rawBody) ? rawBody.toString('utf8') : String(rawBody);
  const parts = String(header || '').split(',').map((s) => s.trim().split('='));
  const t = Number(parts.find(([k]) => k === 't')?.[1]);
  const sigs = parts.filter(([k]) => k === 'v1').map(([, v]) => v);
  if (!t || !sigs.length) throw new Error('Bad signature header');
  if (Math.abs(Date.now() / 1000 - t) > toleranceSec) throw new Error('Signature timestamp outside tolerance');
  const expected = Buffer.from(crypto.createHmac('sha256', secret).update(`${t}.${payload}`).digest('hex'));
  const ok = sigs.some((s) => { const b = Buffer.from(s); return b.length === expected.length && crypto.timingSafeEqual(b, expected); });
  if (!ok) throw new Error('Signature mismatch');
  return JSON.parse(payload);
}
