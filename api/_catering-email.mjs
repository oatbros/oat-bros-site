// Transactional email via Resend's HTTP API (no SDK dependency).
// Env: RESEND_API_KEY, CATERING_EMAIL_FROM (e.g. "Oat Bros <catering@oatbros.com>" on a verified domain).

import { addDays } from './_catering-time.mjs';

let transport = null;
/** Dev/test hook: inject (msg) => Promise. */
export function setEmailTransport(t) { transport = t; }

export async function sendEmail(msg) {
  if (transport) return transport(msg);
  const key = process.env.RESEND_API_KEY;
  const from = process.env.CATERING_EMAIL_FROM;
  if (!key || !from) throw Object.assign(new Error('Email not configured (RESEND_API_KEY / CATERING_EMAIL_FROM)'), { code: 'email_not_configured' });
  const r = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: msg.to, reply_to: msg.replyTo, subject: msg.subject, html: msg.html, text: msg.text }),
  });
  if (!r.ok) throw new Error(`Resend ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const money = (c) => `$${(c / 100).toFixed(2)}`;

export function prettyDate(d) {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en-NZ', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
}
export function prettyTime(t) {
  const [h, m] = t.split(':').map(Number);
  return `${((h + 11) % 12) + 1}${m ? ':' + String(m).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`;
}

function linesTable(order) {
  const rows = order.lines.map((l) => {
    const opts = l.options.length ? `<br><span style="color:#555;font-size:13px">${esc(l.options.map((o) => o.name).join(', '))}</span>` : '';
    const note = l.note ? `<br><span style="color:#555;font-size:13px">Note: ${esc(l.note)}</span>` : '';
    return `<tr><td style="padding:8px 0;border-bottom:1px solid #ddd6c4;vertical-align:top">${l.qty} × ${esc(l.name)}${opts}${note}</td><td style="padding:8px 0;border-bottom:1px solid #ddd6c4;text-align:right;vertical-align:top">${money(l.lineCents)}</td></tr>`;
  }).join('');
  return `<table style="width:100%;border-collapse:collapse;font-size:15px">${rows}
  <tr><td style="padding:8px 0">Subtotal</td><td style="text-align:right">${money(order.subtotalCents)}</td></tr>
  ${order.mode === 'delivery' ? `<tr><td style="padding:4px 0">Delivery</td><td style="text-align:right">${order.deliveryCents ? money(order.deliveryCents) : 'Free'}</td></tr>` : ''}
  <tr><td style="padding:8px 0;font-weight:700">Total paid (NZD)</td><td style="text-align:right;font-weight:700">${money(order.totalCents)}</td></tr>
  <tr><td style="padding:0;color:#555;font-size:13px">Includes GST</td><td style="text-align:right;color:#555;font-size:13px">${money(order.gstCents)}</td></tr></table>`;
}

function fulfilmentText(order, location) {
  const when = `${prettyDate(order.date)}, ${prettyTime(order.slotStart)}–${prettyTime(order.slotEnd)}`;
  if (order.mode === 'delivery') {
    const a = order.address || {};
    return { when, where: [a.line1, a.line2, a.suburb, a.city, a.postcode].filter(Boolean).join(', '), label: 'Delivery' };
  }
  return { when, where: location?.collection?.pickupPoint || location?.address || '', label: 'Collection' };
}

const shell = (inner) => `<!doctype html><html><body style="margin:0;background:#f6efdf;font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;color:#12120f">
<div style="max-width:600px;margin:0 auto;padding:32px 24px">${inner}
<p style="margin-top:32px;font-size:12px;color:#555">Oat Bros · 140 Productions Limited · Aotearoa, New Zealand</p></div></body></html>`;

export function customerEmail(order, location) {
  const f = fulfilmentText(order, location);
  const html = shell(`
  <p style="font-size:12px;letter-spacing:.08em;text-transform:uppercase;font-weight:700;margin:0 0 8px">Order ${esc(order.ref)}</p>
  <h1 style="color:#0a38ed;font-size:28px;margin:0 0 16px">Thanks ${esc(order.customer.name.split(' ')[0])}, your oats are booked.</h1>
  <p style="font-size:15px;line-height:1.4">We've got your catering order and payment. Here are the details. Reply to this email if anything needs to change.</p>
  <p style="font-size:15px;line-height:1.4;border-top:1px solid #12120f;padding-top:16px"><strong>${f.label}</strong><br>${esc(f.when)}<br>${esc(f.where)}
  ${order.instructions ? `<br><span style="color:#555">Instructions: ${esc(order.instructions)}</span>` : ''}
  ${order.dietaryNotes ? `<br><span style="color:#555">Dietary notes: ${esc(order.dietaryNotes)}</span>` : ''}</p>
  ${linesTable(order)}
  <p style="font-size:13px;color:#555;margin-top:24px">Need to make a change? Email hello@oatbros.com with your order reference ${esc(order.ref)} at least 24 hours before your ${f.label.toLowerCase()} time.</p>`);
  return {
    subject: `Your Oat Bros catering order ${order.ref}`,
    html,
    text: `Oat Bros catering order ${order.ref}\n${f.label}: ${f.when}\n${f.where}\n\n${order.lines.map((l) => `${l.qty} x ${l.name}${l.options.length ? ' (' + l.options.map((o) => o.name).join(', ') + ')' : ''} ${money(l.lineCents)}`).join('\n')}\n\nTotal paid: ${money(order.totalCents)} NZD (incl. GST ${money(order.gstCents)})`,
  };
}

export function teamEmail(order, location, adminUrl) {
  const f = fulfilmentText(order, location);
  const c = order.customer;
  const html = shell(`
  <h1 style="color:#0a38ed;font-size:24px;margin:0 0 12px">New catering order ${esc(order.ref)}: ${money(order.totalCents)}</h1>
  <p style="font-size:15px;line-height:1.5"><strong>${f.label}: ${esc(location?.name || order.locationId)}</strong><br>${esc(f.when)}<br>${esc(f.where)}</p>
  <p style="font-size:15px;line-height:1.5"><strong>${esc(c.name)}</strong>${c.company ? ' · ' + esc(c.company) : ''}<br>${esc(c.email)} · ${esc(c.phone)}
  ${c.poNumber ? `<br>PO: ${esc(c.poNumber)}` : ''}</p>
  ${order.instructions ? `<p style="font-size:15px"><strong>Delivery instructions:</strong> ${esc(order.instructions)}</p>` : ''}
  ${order.dietaryNotes ? `<p style="font-size:15px;background:#fff;padding:10px;border:1px solid #0a38ed"><strong>Dietary notes:</strong> ${esc(order.dietaryNotes)}</p>` : ''}
  ${linesTable(order)}
  <p style="font-size:13px;margin-top:16px">Total portions: ${order.units}. ${adminUrl ? `<a href="${esc(adminUrl)}">Open in admin</a>` : ''}</p>`);
  return { subject: `New catering order ${order.ref}: ${f.label} ${order.date} ${order.slotStart} (${location?.name || ''})`, html, text: html.replace(/<[^>]+>/g, ' ') };
}

export { addDays };
