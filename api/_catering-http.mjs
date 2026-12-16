// Minimal request/response helpers that work with Vercel's Node runtime and the local dev server.

export function send(res, status, body, headers = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(body));
}

export async function readRaw(req) {
  if (typeof req.rawBody === 'string' || Buffer.isBuffer(req.rawBody)) return Buffer.from(req.rawBody);
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 1e6) throw Object.assign(new Error('Body too large'), { status: 413 }); chunks.push(c); }
  return Buffer.concat(chunks);
}

export async function readJson(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return req.body ? JSON.parse(req.body) : {};
  const raw = await readRaw(req);
  return raw.length ? JSON.parse(raw.toString('utf8')) : {};
}

export function queryOf(req) {
  if (req.query && typeof req.query === 'object') return req.query;
  return Object.fromEntries(new URL(req.url, 'http://x').searchParams);
}

export function originOf(req) {
  if (process.env.SITE_URL) return process.env.SITE_URL.replace(/\/$/, '');
  const proto = req.headers['x-forwarded-proto'] || 'http';
  return `${proto}://${req.headers['x-forwarded-host'] || req.headers.host}`;
}

export function clientIp(req) {
  return String(req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '').split(',')[0].trim();
}

/** Wrap a handler: consistent JSON errors, never leaks internals. */
export function handle(fn) {
  return async (req, res) => {
    try { await fn(req, res); }
    catch (e) {
      if (e.code === 'not_configured') {
        console.error('[catering] not configured:', e.message);
        return send(res, 503, { error: 'not_configured', message: 'Online ordering isn’t set up yet. Please send an enquiry instead.' });
      }
      if (e.status && e.status < 500) return send(res, e.status, { error: e.code || 'bad_request', message: e.message });
      if (e instanceof SyntaxError) return send(res, 400, { error: 'bad_json', message: 'Invalid request.' });
      console.error('[catering] error', e);
      send(res, 500, { error: 'server_error', message: 'Something went wrong on our side. Please try again.' });
    }
  };
}

export const httpError = (status, code, message) => Object.assign(new Error(message), { status, code });

export const clean = (v, n = 200) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) : '');
export const cleanMultiline = (v, n = 1000) => (typeof v === 'string' ? v.replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').trim().slice(0, n) : '');
