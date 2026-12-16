// Admin authentication: one shared password (CATERING_ADMIN_PASSWORD) and an
// HMAC-signed, HttpOnly session cookie (CATERING_ADMIN_SECRET, 32+ random chars).

import crypto from 'node:crypto';
import { httpError, clientIp } from './_catering-http.mjs';

const COOKIE = 'ob_catering_admin';
const TTL_HOURS = 12;

function secret() {
  const s = process.env.CATERING_ADMIN_SECRET;
  if (!s || s.length < 32) throw Object.assign(new Error('CATERING_ADMIN_SECRET must be set (32+ chars)'), { code: 'not_configured' });
  return s;
}
const sign = (v) => crypto.createHmac('sha256', secret()).update(v).digest('base64url');

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

export function checkPassword(pw) {
  const expected = process.env.CATERING_ADMIN_PASSWORD;
  if (!expected || expected.length < 10) throw Object.assign(new Error('CATERING_ADMIN_PASSWORD must be set (10+ chars)'), { code: 'not_configured' });
  return typeof pw === 'string' && safeEqual(pw, expected);
}

export function sessionCookie(req) {
  const exp = Date.now() + TTL_HOURS * 3600e3;
  const v = `${exp}.${sign(String(exp))}`;
  const secure = !/^(localhost|127\.0\.0\.1)(:|$)/.test(req.headers.host || '') ? '; Secure' : '';
  return `${COOKIE}=${v}; Path=/api/catering-admin; HttpOnly; SameSite=Strict; Max-Age=${TTL_HOURS * 3600}${secure}`;
}
export const clearCookie = () => `${COOKIE}=; Path=/api/catering-admin; HttpOnly; SameSite=Strict; Max-Age=0`;

export function isAuthed(req) {
  const raw = String(req.headers.cookie || '').split(';').map((s) => s.trim()).find((s) => s.startsWith(COOKIE + '='));
  if (!raw) return false;
  const [exp, sig] = raw.slice(COOKIE.length + 1).split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  return safeEqual(sig, sign(exp));
}

export function requireAdmin(req) {
  if (!isAuthed(req)) throw httpError(401, 'unauthorised', 'Please sign in.');
  // CSRF: state-changing admin requests must come from our own pages.
  if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'oatbros-admin') throw httpError(403, 'forbidden', 'Bad request origin.');
}

/** Simple DB-backed throttle: 8 failed attempts / 15 min / IP. */
export async function throttle(q, req) {
  const ip = clientIp(req) || 'unknown';
  await q.query("delete from catering_login_attempts where at < now() - interval '1 day'");
  const { rows } = await q.query("select count(*)::int as n from catering_login_attempts where ip = $1 and at > now() - interval '15 minutes'", [ip]);
  if (rows[0].n >= 8) throw httpError(429, 'too_many_attempts', 'Too many attempts. Try again in 15 minutes.');
  return () => q.query('insert into catering_login_attempts (ip) values ($1)', [ip]);
}
