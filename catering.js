// Oat Bros catering storefront. Vanilla JS, no build step.
// Prices shown here are for display; the server re-prices and validates everything at checkout.

const API = '/api/catering';
const STORE_KEY = 'ob-catering-v1';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (c) => '$' + (c / 100).toFixed(2);
const moneyShort = (c) => (c % 100 ? money(c) : '$' + c / 100);

// ---------------------------------------------------------------- state
const state = {
  menu: null, settings: null,
  cart: [], // { key, productId, qty, options: {groupId: [optionId]}, note }
  fulfilment: { locationId: null, mode: 'delivery', address: { line1: '', line2: '', suburb: '', city: '', postcode: '' }, date: null, slot: null },
  checkout: { key: null, ref: null },
  customer: {},
  availability: null, // { locationId, mode, dates }
};

function load() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) || '{}');
    if (Array.isArray(s.cart)) state.cart = s.cart;
    if (s.fulfilment) state.fulfilment = { ...state.fulfilment, ...s.fulfilment, address: { ...state.fulfilment.address, ...(s.fulfilment.address || {}) } };
    if (s.checkout) state.checkout = s.checkout;
    if (s.customer) state.customer = s.customer;
  } catch { /* storage unavailable or corrupt: start fresh */ }
}
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify({ cart: state.cart, fulfilment: state.fulfilment, checkout: state.checkout, customer: state.customer })); } catch { /* private mode */ }
}
window.addEventListener('storage', (e) => { if (e.key === STORE_KEY) { load(); renderAll(); } }); // keep tabs in sync

async function api(path, opts = {}) {
  const r = await fetch(API + path, { ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  let data = null;
  try { data = await r.json(); } catch { /* non-JSON */ }
  if (!r.ok) throw Object.assign(new Error(data?.message || 'Something went wrong. Please try again.'), { code: data?.error, status: r.status });
  return data;
}

// ---------------------------------------------------------------- helpers
const product = (id) => state.menu?.products.find((p) => p.id === id);
const loc = () => state.settings?.locations.find((l) => l.id === state.fulfilment.locationId) || null;
const mode = () => state.fulfilment.mode;

function unitPrice(p, options) {
  let c = p.priceCents;
  for (const g of p.optionGroups || []) for (const id of options?.[g.id] || []) c += g.options.find((o) => o.id === id)?.priceDeltaCents || 0;
  return c;
}
function optionNames(p, options) {
  const out = [];
  for (const g of p.optionGroups || []) for (const id of options?.[g.id] || []) { const o = g.options.find((x) => x.id === id); if (o) out.push(o.name); }
  return out;
}
function defaultOptions(p) {
  const o = {};
  for (const g of p.optionGroups || []) if (g.required && g.type === 'single') { const first = g.options.find((x) => x.available !== false); if (first) o[g.id] = [first.id]; }
  return o;
}
function needsChoice(p) { return (p.optionGroups || []).some((g) => g.required && g.type !== 'single'); }
const lineKey = (productId, options, note = '') => productId + '|' + JSON.stringify(Object.keys(options || {}).sort().map((k) => [k, [...options[k]].sort()])) + '|' + note;

function cartLines() {
  return state.cart.map((l) => {
    const p = product(l.productId);
    if (!p) return { ...l, missing: true, unitCents: 0, lineCents: 0, name: 'Unavailable item' };
    const unitCents = unitPrice(p, l.options);
    let warn = '';
    if (!p.available) warn = 'Currently unavailable. Please remove.';
    else if (state.fulfilment.locationId && p.locations && !p.locations.includes(state.fulfilment.locationId)) warn = `Not available from ${loc()?.name}. Please remove.`;
    else if (l.qty < (p.minQty || 1)) warn = `Minimum ${p.minQty}.`;
    return { ...l, p, name: p.name, unitCents, lineCents: unitCents * l.qty, units: l.qty * (p.packSize || 1), opts: optionNames(p, l.options), warn };
  });
}

function zoneFor(postcode) {
  const l = loc();
  if (!l?.delivery?.enabled || !/^\d{4}$/.test(postcode || '')) return null;
  return l.delivery.zones.find((z) => z.postcodes.includes(postcode)) || null;
}
function computeTotals() {
  const lines = cartLines();
  const subtotal = lines.reduce((s, l) => s + l.lineCents, 0);
  const units = lines.reduce((s, l) => s + (l.units || 0), 0);
  const count = state.cart.reduce((s, l) => s + l.qty, 0);
  const l = loc();
  const zone = mode() === 'delivery' ? zoneFor(state.fulfilment.address.postcode) : null;
  let delivery = 0, minimum = 0;
  if (l) {
    if (mode() === 'delivery') {
      minimum = Math.max(l.delivery.minOrderCents || 0, zone?.minOrderCents || 0);
      if (zone) delivery = zone.freeOverCents && subtotal >= zone.freeOverCents ? 0 : zone.feeCents;
    } else minimum = l.collection.minOrderCents || 0;
  }
  const total = subtotal + delivery;
  const gst = Math.round((total * (state.settings?.gstRate ?? 0.15)) / (1 + (state.settings?.gstRate ?? 0.15)));
  return { lines, subtotal, units, count, delivery, zone, minimum, total, gst, hasWarn: lines.some((x) => x.warn || x.missing) };
}

function fmtDate(d, long = false) {
  if (!d) return '';
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en-NZ', { weekday: long ? 'long' : 'short', day: 'numeric', month: long ? 'long' : 'short', timeZone: 'UTC' });
}
function fmtTime(t) { const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}${m ? ':' + String(m).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`; }
function slotLabel(start) {
  const s = state.availability?.dates?.find((d) => d.date === state.fulfilment.date)?.slots.find((x) => x.start === start);
  return s ? `${fmtTime(s.start)}–${fmtTime(s.end)}` : fmtTime(start);
}
function addressText(a) { return [a.line1, a.line2, a.suburb, a.city, a.postcode].filter(Boolean).join(', '); }

function toast(msg) {
  const t = $('#cb-toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 2600);
}

function fulfilmentMissing() {
  const f = state.fulfilment;
  if (!f.locationId || !loc()) return 'location';
  if (f.mode === 'delivery' && !zoneFor(f.address.postcode)) return 'address';
  if (f.mode === 'delivery' && (!f.address.line1 || !f.address.city)) return 'address';
  if (!f.date) return 'date';
  if (!f.slot) return 'time';
  return null;
}

// ---------------------------------------------------------------- site chrome (header toggle + enquiry form)
function initChrome() {
  const toggle = $('.nav-toggle'), nav = $('.site-header .nav');
  toggle?.addEventListener('click', () => {
    const open = nav.classList.toggle('nav-open');
    toggle.setAttribute('aria-expanded', String(open));
  });
  nav?.addEventListener('click', (e) => { if (e.target.closest('a')) { nav.classList.remove('nav-open'); toggle.setAttribute('aria-expanded', 'false'); } });

  const form = $('#cb-enquiry-form'), status = $('#cb-enquiry-status');
  form?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!form.reportValidity()) return;
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true; status.textContent = 'Sending…';
    try {
      const r = await fetch(form.action, { method: 'POST', headers: { Accept: 'application/json' }, body: new FormData(form) });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || d.success === false) throw new Error(d.message || 'Failed');
      form.reset(); status.textContent = 'Thanks! Your enquiry is with the Oat Bros team. We’ll be in touch soon.';
    } catch {
      status.innerHTML = 'Sorry, that didn’t send. Please email <a href="mailto:hello@oatbros.com">hello@oatbros.com</a>.';
    } finally { btn.disabled = false; }
  });
}

// ---------------------------------------------------------------- catalogue
function renderCatalogue() {
  const wrap = $('#cb-catalogue');
  const { categories, products } = state.menu;
  const inCart = new Map();
  for (const l of state.cart) inCart.set(l.productId, (inCart.get(l.productId) || 0) + l.qty);
  const locId = state.fulfilment.locationId;

  wrap.innerHTML = categories.map((c) => {
    const items = products.filter((p) => p.categoryId === c.id);
    if (!items.length) return '';
    return `<section class="cb-category" id="cat-${esc(c.id)}" aria-labelledby="cat-h-${esc(c.id)}">
      <h2 id="cat-h-${esc(c.id)}">${esc(c.name)}</h2>${c.description ? `<p>${esc(c.description)}</p>` : ''}
      <div class="cb-grid">${items.map((p) => {
        const off = !p.available || (locId && p.locations && !p.locations.includes(locId));
        const n = inCart.get(p.id);
        return `<article class="cb-card${off ? ' is-unavailable' : ''}" data-id="${esc(p.id)}">
          <button type="button" class="cb-card-hit" data-open-product="${esc(p.id)}" aria-label="${esc(p.name)}, ${money(p.priceCents)}. View details"></button>
          <div class="cb-card-img">
            ${p.image ? `<img src="${esc(p.image)}" alt="" loading="lazy" decoding="async" width="500" height="400" onerror="this.remove()">` : ''}
            ${p.image ? '' : `<div class="cb-noimg" aria-hidden="true">${esc(p.name)}</div>`}
            ${n ? `<span class="cb-in-basket">${n} in basket</span>` : ''}
            ${off ? '' : `<button type="button" class="cb-add" data-quick-add="${esc(p.id)}" aria-label="Add ${esc(p.name)} to basket">+</button>`}
          </div>
          <div class="cb-card-body">
            <h3>${esc(p.name)}</h3>
            <p class="cb-card-desc">${esc(p.description)}</p>
            <div class="cb-card-meta">
              <span class="cb-price">${money(p.priceCents)}</span>
              <span class="cb-meta-soft">${esc([p.serves, p.minQty > 1 ? `min ${p.minQty}` : ''].filter(Boolean).join(' · '))}</span>
              ${p.dietary?.length ? `<span class="cb-tags">${p.dietary.map((d) => `<span class="cb-tag" title="${esc(dietName(d))}">${esc(d)}</span>`).join('')}</span>` : ''}
            </div>
            ${off ? `<span class="cb-unavail-note">${!p.available ? 'Currently unavailable' : `Not available from ${esc(loc()?.name || 'this location')}`}</span>` : ''}
          </div>
        </article>`;
      }).join('')}</div>
    </section>`;
  }).join('');

  $('#cb-nav-list').innerHTML = categories.filter((c) => products.some((p) => p.categoryId === c.id))
    .map((c) => `<li><a href="#cat-${esc(c.id)}" data-cat="${esc(c.id)}">${esc(c.name)}</a></li>`).join('');
  initScrollSpy();
}
const DIET = { V: 'Vegetarian', VG: 'Vegan', GF: 'Gluten free', DF: 'Dairy free', NF: 'Nut free' };
const dietName = (d) => DIET[d] || d;

let spyBound = false;
function initScrollSpy() {
  updateSpy();
  if (spyBound) return;
  spyBound = true;
  let raf = 0;
  window.addEventListener('scroll', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(updateSpy); }, { passive: true });
  window.addEventListener('resize', updateSpy, { passive: true });
}
// Active category = last one whose heading has passed the sticky offset; the last
// category wins once the end of the catalogue is on screen.
function updateSpy() {
  const sections = $$('.cb-category');
  if (!sections.length) return;
  const offset = (matchMedia('(max-width: 1100px)').matches ? 140 : 100) + 20;
  let active = sections[0];
  for (const s of sections) if (s.getBoundingClientRect().top <= offset) active = s;
  const cat = $('#cb-catalogue').getBoundingClientRect();
  if (cat.bottom <= window.innerHeight + 4 && window.scrollY > 0) active = sections.at(-1);
  const id = active.id.slice(4);
  let current = null;
  for (const a of $$('#cb-nav-list a')) { const on = a.dataset.cat === id; a.setAttribute('aria-current', String(on)); if (on) current = a; }
  const ul = $('#cb-nav-list');
  if (current && ul.scrollWidth > ul.clientWidth && updateSpy.last !== id) ul.scrollTo({ left: current.offsetLeft - 20, behavior: 'smooth' });
  updateSpy.last = id;
}

// ---------------------------------------------------------------- product modal
function openProduct(id) {
  const p = product(id);
  if (!p) return;
  const dlg = $('#cb-product'), form = $('#cb-product-form');
  const sel = defaultOptions(p);
  const min = p.minQty || 1, step = p.qtyStep || 1, max = p.maxQty || 1000;
  let qty = min;
  const locId = state.fulfilment.locationId;
  const off = !p.available || (locId && p.locations && !p.locations.includes(locId));

  form.innerHTML = `
    <button type="button" class="cb-icon-btn cb-close-float" data-close aria-label="Close">Close</button>
    <div class="cb-product-main">
      <div class="cb-product-img">${p.image ? `<img src="${esc(p.image)}" alt="${esc(p.name)}" onerror="this.remove()">` : `<div class="cb-noimg" style="position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-weight:700;font-size:22px;color:var(--blue);padding:30px;text-align:center">${esc(p.name)}</div>`}</div>
      <div class="cb-product-info">
        <h2 id="cb-p-name">${esc(p.name)}</h2>
        <div class="cb-card-meta"><span class="cb-price">${money(p.priceCents)}</span><span class="cb-meta-soft">${esc(p.unitLabel || '')}${p.serves ? ' · ' + esc(p.serves) : ''}</span></div>
        <p>${esc(p.description)}</p>
        <div class="cb-facts">
          ${p.dietary?.length ? `<div><b>Dietary:</b> ${p.dietary.map(dietName).map(esc).join(', ')}</div>` : ''}
          <div><b>Allergens:</b> ${p.allergens?.length ? p.allergens.map(esc).join(', ') : 'None listed. Please ask if unsure.'}</div>
          ${min > 1 ? `<div><b>Minimum order:</b> ${min}${step > 1 ? `, in multiples of ${step}` : ''}</div>` : ''}
        </div>
        ${(p.optionGroups || []).map((g) => `
          <fieldset class="cb-optgroup" data-group="${esc(g.id)}">
            <legend>${esc(g.name)}<small>${g.required ? 'Required' : 'Optional'}${g.type === 'multi' && g.max ? ` · up to ${g.max}` : ''}</small></legend>
            ${g.options.map((o) => `<label class="cb-opt-row${o.available === false ? ' is-disabled' : ''}">
              <input type="${g.type === 'single' ? 'radio' : 'checkbox'}" name="g-${esc(g.id)}" value="${esc(o.id)}" ${sel[g.id]?.includes(o.id) ? 'checked' : ''} ${o.available === false ? 'disabled' : ''}>
              <span>${esc(o.name)}</span><span>${o.priceDeltaCents ? '+' + money(o.priceDeltaCents) : ''}</span></label>`).join('')}
          </fieldset>`).join('')}
        <div class="form-field" style="margin:0"><label for="cb-p-note">Note for the kitchen <span class="cb-opt">(optional)</span></label>
          <textarea id="cb-p-note" rows="2" maxlength="300" placeholder="E.g. label 2 as gluten free"></textarea></div>
        <p class="cb-form-error" id="cb-p-error" role="alert" hidden></p>
      </div>
    </div>
    <div class="cb-dialog-foot">
      <div class="cb-stepper is-lg" role="group" aria-label="Quantity">
        <button type="button" data-step="-1" aria-label="Decrease quantity">−</button>
        <input type="number" id="cb-p-qty" inputmode="numeric" min="${min}" max="${max}" step="${step}" value="${qty}" aria-label="Quantity">
        <button type="button" data-step="1" aria-label="Increase quantity">+</button>
      </div>
      <button type="submit" class="btn btn-solid" id="cb-p-add" ${off ? 'disabled' : ''} style="flex:1;justify-content:space-between;padding:14px 18px;font-size:14px">
        <span>${off ? 'Unavailable' : 'Add to basket'}</span><span id="cb-p-total"></span></button>
    </div>`;

  const read = () => {
    const out = {};
    for (const g of p.optionGroups || []) out[g.id] = $$(`input[name="g-${CSS.escape(g.id)}"]:checked`, form).map((i) => i.value);
    return out;
  };
  const update = () => {
    const opts = read();
    for (const g of p.optionGroups || []) {
      if (g.type === 'multi' && g.max) {
        const n = opts[g.id].length;
        $$(`input[name="g-${CSS.escape(g.id)}"]`, form).forEach((i) => { if (!i.checked) i.disabled = n >= g.max || g.options.find((o) => o.id === i.value)?.available === false; });
      }
    }
    $('#cb-p-total', form).textContent = money(unitPrice(p, opts) * qty);
    $('[data-step="-1"]', form).disabled = qty - step < min;
    $('[data-step="1"]', form).disabled = qty + step > max;
  };
  form.onchange = update;
  form.onclick = (e) => {
    const b = e.target.closest('[data-step]');
    if (b) { qty = Math.min(max, Math.max(min, qty + Number(b.dataset.step) * step)); $('#cb-p-qty', form).value = qty; update(); }
    if (e.target.closest('[data-close]')) dlg.close();
  };
  $('#cb-p-qty', form).oninput = (e) => { const v = parseInt(e.target.value, 10); if (Number.isInteger(v)) { qty = v; update(); } };
  $('#cb-p-qty', form).onblur = (e) => { qty = Math.min(max, Math.max(min, min + Math.round((qty - min) / step) * step || 0)); e.target.value = qty; update(); };
  form.onsubmit = (e) => {
    e.preventDefault();
    const opts = read();
    for (const g of p.optionGroups || []) {
      if (g.required && !opts[g.id].length) { const err = $('#cb-p-error', form); err.textContent = `Choose ${g.name.toLowerCase()}.`; err.hidden = false; return; }
    }
    addToCart(p, qty, opts, $('#cb-p-note', form).value.trim());
    dlg.close();
  };
  update();
  dlg.showModal();
  dlg.addEventListener('click', backdropClose);
}
function backdropClose(e) { if (e.target === e.currentTarget) e.currentTarget.close(); }

function addToCart(p, qty, options, note = '') {
  const key = lineKey(p.id, options, note);
  const existing = state.cart.find((l) => l.key === key);
  if (existing) existing.qty += qty;
  else state.cart.push({ key, productId: p.id, qty, options, note });
  save(); renderAll();
  toast(`Added ${qty} × ${p.name}`);
}

// ---------------------------------------------------------------- basket
function renderBasket() {
  const t = computeTotals();
  const l = loc(), f = state.fulfilment;

  // Fulfilment summary
  const fEl = $('#cb-basket-fulfil');
  if (!l) fEl.innerHTML = `<strong>Choose your location</strong><button type="button" data-open="location">Set delivery or collection</button>`;
  else {
    const where = f.mode === 'delivery' ? (f.address.line1 ? addressText(f.address) : 'Add delivery address') : `Collect from ${l.storeName}`;
    const when = f.date ? `${fmtDate(f.date)}${f.slot ? ', ' + slotLabel(f.slot) : ' · choose a time'}` : 'Choose a date and time';
    fEl.innerHTML = `<strong>${f.mode === 'delivery' ? 'Delivery' : 'Collection'} · ${esc(l.name)}</strong>${esc(where)}<br>${esc(when)}<br><button type="button" data-open="${fulfilmentMissing() || 'location'}">Change</button>`;
  }

  const body = $('#cb-basket-body');
  if (!state.cart.length) {
    body.innerHTML = `<div class="cb-empty"><strong>Your basket is empty</strong>Add some oats to get started.</div>`;
  } else {
    body.innerHTML = t.lines.map((x) => {
      const p = x.p, min = p?.minQty || 1, step = p?.qtyStep || 1;
      return `<div class="cb-line" data-key="${esc(x.key)}">
        <div><p class="cb-line-name">${esc(x.name)}</p>${x.opts?.length ? `<p class="cb-line-opts">${esc(x.opts.join(', '))}</p>` : ''}${x.note ? `<p class="cb-line-opts">Note: ${esc(x.note)}</p>` : ''}</div>
        <div class="cb-line-price">${money(x.lineCents)}<span class="cb-line-unit">${money(x.unitCents)} each</span></div>
        ${x.warn || x.missing ? `<p class="cb-line-warn">${esc(x.warn || 'No longer on the menu. Please remove.')}</p>` : ''}
        <div class="cb-line-actions">
          ${x.missing ? '<span></span>' : `<div class="cb-stepper" role="group" aria-label="Quantity of ${esc(x.name)}">
            <button type="button" data-line-step="-1" aria-label="Decrease" ${x.qty - step < min ? 'disabled' : ''}>−</button>
            <input type="number" inputmode="numeric" value="${x.qty}" min="${min}" step="${step}" data-line-qty aria-label="Quantity">
            <button type="button" data-line-step="1" aria-label="Increase">+</button></div>`}
          <button type="button" class="cb-link-btn" data-remove>Remove</button>
        </div></div>`;
    }).join('');
  }

  const foot = $('#cb-basket-foot');
  const missing = fulfilmentMissing();
  let reason = '';
  if (!state.cart.length) reason = '';
  else if (t.hasWarn) reason = 'Fix the highlighted items to continue.';
  else if (missing) reason = { location: 'Choose a location to continue.', address: 'Add a delivery address in our area.', date: 'Choose a date to continue.', time: 'Choose a time to continue.' }[missing];
  else if (t.subtotal < t.minimum) reason = `Add ${money(t.minimum - t.subtotal)} more to reach the ${moneyShort(t.minimum)} ${mode()} minimum.`;
  const canCheckout = state.cart.length && !reason && state.settings.orderingEnabled;

  foot.innerHTML = state.cart.length ? `
    <table class="cb-totals">
      <tr><td>Subtotal</td><td>${money(t.subtotal)}</td></tr>
      ${mode() === 'delivery' ? `<tr><td>Delivery${t.zone ? ` (${esc(t.zone.name)})` : ''}</td><td>${t.zone ? (t.delivery ? money(t.delivery) : 'Free') : '—'}</td></tr>` : ''}
      <tr class="cb-total"><td>Total</td><td>${money(t.total)}</td></tr>
      <tr class="cb-gst"><td>Includes GST</td><td>${money(t.gst)}</td></tr>
    </table>
    ${t.minimum && t.subtotal < t.minimum ? `<div class="cb-min">${moneyShort(t.minimum)} minimum for ${mode()}<div class="cb-min-bar"><span style="width:${Math.min(100, (t.subtotal / t.minimum) * 100).toFixed(0)}%"></span></div></div>`
      : t.zone?.freeOverCents && t.delivery ? `<div class="cb-min">Free delivery over ${moneyShort(t.zone.freeOverCents)}</div>` : ''}
    <button type="button" class="btn btn-solid cb-wide cb-checkout-btn" id="cb-go-checkout" ${canCheckout ? '' : 'aria-disabled="true"'}>Checkout · ${money(t.total)}</button>
    ${reason ? `<p class="cb-block-reason">${esc(reason)}</p>` : ''}
    ${!state.settings.orderingEnabled ? '<p class="cb-block-reason">Online ordering is paused. Please send an enquiry below.</p>' : ''}`
    : `${l && t.minimum ? `<p class="cb-block-reason">${moneyShort(t.minimum)} minimum for ${mode()} from ${esc(l.name)}.</p>` : ''}`;

  // Mobile bar
  const bar = $('#cb-mobile-bar');
  bar.hidden = !state.cart.length || !$('#cb-checkout').hidden;
  $('#cb-mobile-count').textContent = t.count;
  $('#cb-mobile-total').textContent = money(t.total);
}

function initBasketEvents() {
  const basket = $('#cb-basket');
  basket.addEventListener('click', (e) => {
    const line = e.target.closest('.cb-line');
    if (line) {
      const item = state.cart.find((l) => l.key === line.dataset.key);
      if (e.target.closest('[data-remove]')) { state.cart = state.cart.filter((l) => l !== item); save(); renderAll(); toast('Removed from basket'); return; }
      const stepBtn = e.target.closest('[data-line-step]');
      if (stepBtn && item) {
        const p = product(item.productId), step = p?.qtyStep || 1, min = p?.minQty || 1;
        const next = item.qty + Number(stepBtn.dataset.lineStep) * step;
        if (next < min) return;
        item.qty = Math.min(p?.maxQty || 1000, next); save(); renderAll();
      }
    }
    if (e.target.closest('#cb-go-checkout')) startCheckout();
    if (e.target.closest('#cb-basket-close')) closeDrawer();
  });
  basket.addEventListener('change', (e) => {
    if (!e.target.matches('[data-line-qty]')) return;
    const item = state.cart.find((l) => l.key === e.target.closest('.cb-line').dataset.key);
    const p = product(item.productId), min = p?.minQty || 1, step = p?.qtyStep || 1;
    let v = parseInt(e.target.value, 10);
    if (!Number.isInteger(v) || v < 1) v = min;
    v = Math.max(min, min + Math.round((v - min) / step) * step);
    item.qty = Math.min(p?.maxQty || 1000, v); save(); renderAll();
  });
  $('#cb-mobile-bar').addEventListener('click', openDrawer);
  $('#cb-scrim').addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && basket.classList.contains('is-open')) closeDrawer(); });
}
let lastFocus;
function openDrawer() {
  lastFocus = document.activeElement;
  $('#cb-toast').hidden = true;
  $('#cb-basket').classList.add('is-open'); $('#cb-scrim').hidden = false;
  $('#cb-basket').setAttribute('role', 'dialog'); $('#cb-basket').setAttribute('aria-modal', 'true');
  document.body.style.overflow = 'hidden';
  $('#cb-basket-close').focus();
}
function closeDrawer() {
  $('#cb-basket').classList.remove('is-open'); $('#cb-scrim').hidden = true;
  $('#cb-basket').removeAttribute('role'); $('#cb-basket').removeAttribute('aria-modal');
  document.body.style.overflow = '';
  lastFocus?.focus?.();
}

// ---------------------------------------------------------------- config bar
function renderConfig() {
  const l = loc(), f = state.fulfilment;
  const set = (id, text, empty) => { const el = $(id); el.textContent = text; el.classList.toggle('is-empty', !!empty); };
  set('#cfg-location', l ? l.name : 'Choose', !l);
  set('#cfg-mode', f.mode === 'delivery' ? 'Delivery' : 'Collection');
  $('#cfg-address-label').textContent = f.mode === 'delivery' ? 'Deliver to' : 'Collect from';
  if (f.mode === 'delivery') set('#cfg-address', f.address.line1 ? addressText(f.address) : 'Add address', !f.address.line1);
  else set('#cfg-address', l ? l.storeName : 'Choose location', !l);
  set('#cfg-date', f.date ? fmtDate(f.date) : 'Choose date', !f.date);
  set('#cfg-time', f.slot ? slotLabel(f.slot) : 'Choose time', !f.slot);
}

// ---------------------------------------------------------------- fulfilment dialog
let draft = null; // edits happen on a copy; Save commits
let calMonth = null;

async function loadAvailability(d) {
  if (!d.locationId) return null;
  const units = computeTotals().units;
  const key = `${d.locationId}|${d.mode}|${units}`;
  if (loadAvailability.cache?.key === key && Date.now() - loadAvailability.cache.at < 60e3) return loadAvailability.cache.data;
  const data = await api(`?action=availability&locationId=${encodeURIComponent(d.locationId)}&mode=${d.mode}&units=${units}`);
  loadAvailability.cache = { key, at: Date.now(), data };
  return data;
}

async function openFulfil(focus = 'location') {
  draft = structuredClone(state.fulfilment);
  if (!draft.locationId && state.settings.locations.length === 1) draft.locationId = state.settings.locations[0].id;
  if (!draft.locationId) focus = 'location';
  const dlg = $('#cb-fulfil');
  $('#f-error').hidden = true;
  renderFulfil();
  if (!dlg.open) dlg.showModal();
  dlg.onclick = (e) => { if (e.target === dlg || e.target.closest('[data-close]')) dlg.close(); };
  await refreshSlots();
  const target = { location: '#f-location-set', mode: '#f-mode-set', address: '#f-address-set', date: '#f-date-set', time: '#f-time-set' }[focus];
  const el = $(target);
  if (el && !el.hidden) { el.scrollIntoView({ block: 'start' }); (el.querySelector('input:not([type=radio]), button[aria-pressed="true"], input:checked, button:not(:disabled)') || el).focus?.({ preventScroll: true }); }
}

function renderFulfil() {
  const locs = state.settings.locations;
  const l = locs.find((x) => x.id === draft.locationId);
  $('#cb-f-title').textContent = 'Delivery or collection';
  $('#f-locations').innerHTML = locs.map((x) => `<label class="cb-choice"><input type="radio" name="f-loc" value="${esc(x.id)}" ${x.id === draft.locationId ? 'checked' : ''}><strong>${esc(x.name)}</strong><small>${esc(x.storeName)}</small></label>`).join('');
  $('#f-modes').innerHTML = ['delivery', 'collection'].map((m) => {
    const ok = !l || l[m]?.enabled;
    const min = l?.[m]?.minOrderCents;
    return `<label class="cb-choice"><input type="radio" name="f-mode" value="${m}" ${draft.mode === m ? 'checked' : ''} ${ok ? '' : 'disabled'}><strong>${m === 'delivery' ? 'Delivery' : 'Collection'}</strong><small>${ok ? (min ? `${moneyShort(min)} minimum` : '&nbsp;') : 'Not available'}</small></label>`;
  }).join('');
  const isDel = draft.mode === 'delivery';
  $('#f-address-set').hidden = !isDel;
  $('#f-collect-info').hidden = isDel || !l;
  if (!isDel && l) $('#f-collect-info').innerHTML = `<strong>Collect from ${esc(l.storeName)}</strong><br>${esc(l.collection.pickupPoint || l.address)}`;
  for (const k of ['line1', 'line2', 'suburb', 'city', 'postcode']) { const i = $('#f-' + k); if (document.activeElement !== i) i.value = draft.address[k] || ''; }
  renderZoneMsg();
  const cfg = l?.[draft.mode];
  $('#f-rules-note').textContent = cfg?.enabled
    ? `Order ${cfg.leadTimeHours ? `at least ${cfg.leadTimeHours} hours ahead` : 'ahead'}${cfg.cutoff ? `, by ${fmtTime(cfg.cutoff.time)} ${cfg.cutoff.daysBefore === 1 ? 'the day before' : cfg.cutoff.daysBefore ? `${cfg.cutoff.daysBefore} days before` : 'on the day'}` : ''}. Times are NZ time.` : '';
}

function renderZoneMsg() {
  const msg = $('#f-zone-msg'), l = state.settings.locations.find((x) => x.id === draft.locationId);
  const pc = draft.address.postcode;
  msg.className = 'cb-zone-msg';
  if (!l || !/^\d{4}$/.test(pc || '')) { msg.textContent = ''; return; }
  const z = l.delivery.zones.find((x) => x.postcodes.includes(pc));
  if (z) { msg.classList.add('is-ok'); msg.textContent = `We deliver to ${pc} (${z.name}): ${z.feeCents ? moneyShort(z.feeCents) + ' delivery' : 'free delivery'}${z.freeOverCents ? `, free over ${moneyShort(z.freeOverCents)}` : ''}${z.minOrderCents ? ` · ${moneyShort(z.minOrderCents)} minimum` : ''}.`; }
  else { msg.classList.add('is-bad'); msg.innerHTML = `Sorry, ${esc(pc)} is outside our ${esc(l.name)} delivery area. Try collection, or <a href="#enquiry" data-close>send us an enquiry</a>.`; }
}

async function refreshSlots() {
  const cal = $('#f-calendar'), slots = $('#f-slots');
  if (!draft.locationId) { cal.innerHTML = '<p class="form-note">Choose a location first.</p>'; slots.innerHTML = ''; return; }
  cal.innerHTML = '<div class="cb-skel" style="height:220px"></div>';
  try {
    const data = await loadAvailability(draft);
    if (data.locationId !== draft.locationId || data.mode !== draft.mode) return; // stale response
    state.availability = data;
    if (draft.date && !data.dates.find((d) => d.date === draft.date)?.available) { draft.date = null; draft.slot = null; }
    renderCalendar(); renderSlots();
  } catch (e) {
    cal.innerHTML = `<p class="cb-form-error">Couldn’t load available dates. <button type="button" class="cb-link-btn" id="f-retry">Try again</button></p>`;
    $('#f-retry').onclick = refreshSlots;
  }
}

function renderCalendar() {
  const dates = state.availability.dates;
  const byDate = new Map(dates.map((d) => [d.date, d]));
  const first = dates[0].date, last = dates.at(-1).date;
  const firstAvail = dates.find((d) => d.available)?.date || first;
  if (!calMonth || calMonth < first.slice(0, 7) || calMonth > last.slice(0, 7)) calMonth = (draft.date || firstAvail).slice(0, 7);
  const [y, m] = calMonth.split('-').map(Number);
  const startDow = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7; // Monday first
  const daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const label = new Date(Date.UTC(y, m - 1, 1)).toLocaleDateString('en-NZ', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  let cells = '';
  for (let i = 0; i < startDow; i++) cells += '<button type="button" class="cb-cal-day is-pad" tabindex="-1" aria-hidden="true" disabled></button>';
  for (let d = 1; d <= daysIn; d++) {
    const ds = `${calMonth}-${String(d).padStart(2, '0')}`;
    const info = byDate.get(ds);
    const ok = info?.available;
    cells += `<button type="button" class="cb-cal-day" data-date="${ds}" ${ok ? '' : 'disabled'} aria-pressed="${ds === draft.date}" aria-label="${fmtDate(ds, true)}${ok ? '' : ', unavailable'}">${d}</button>`;
  }
  const prev = `${calMonth}-01` > first, next = `${calMonth}-31` < last;
  $('#f-calendar').innerHTML = `<div class="cb-cal-head"><button type="button" data-cal="-1" aria-label="Previous month" ${prev ? '' : 'disabled'}>‹</button><span aria-live="polite">${label}</span><button type="button" data-cal="1" aria-label="Next month" ${next ? '' : 'disabled'}>›</button></div>
    <div class="cb-cal-grid">${['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => `<div class="cb-cal-dow" aria-hidden="true">${d}</div>`).join('')}${cells}</div>
    ${dates.some((d) => d.available) ? '' : '<p class="form-note">No dates are available online right now. Please send us an enquiry.</p>'}`;
}

function renderSlots() {
  const el = $('#f-slots');
  if (!draft.date) { el.innerHTML = '<p class="form-note">Choose a date first.</p>'; return; }
  const day = state.availability.dates.find((d) => d.date === draft.date);
  if (!day || !day.slots.length) { el.innerHTML = '<p class="form-note">No times available on this date.</p>'; return; }
  if (draft.slot && !day.slots.find((s) => s.start === draft.slot && s.available)) draft.slot = null;
  el.innerHTML = day.slots.map((s) => `<button type="button" class="cb-slot" data-slot="${s.start}" ${s.available ? '' : 'disabled'} aria-pressed="${s.start === draft.slot}">${fmtTime(s.start)}–${fmtTime(s.end)}${s.available ? '' : `<small>${s.reason === 'full' ? 'Fully booked' : 'Unavailable'}</small>`}</button>`).join('');
}

function initFulfilEvents() {
  const form = $('#cb-fulfil-form');
  form.addEventListener('change', async (e) => {
    if (e.target.name === 'f-loc') {
      draft.locationId = e.target.value; draft.date = null; draft.slot = null;
      const l = state.settings.locations.find((x) => x.id === draft.locationId);
      if (!l[draft.mode]?.enabled) draft.mode = draft.mode === 'delivery' ? 'collection' : 'delivery';
      renderFulfil(); await refreshSlots();
    }
    if (e.target.name === 'f-mode') { draft.mode = e.target.value; draft.slot = null; renderFulfil(); await refreshSlots(); }
  });
  form.addEventListener('input', (e) => {
    const k = e.target.id?.replace('f-', '');
    if (['line1', 'line2', 'suburb', 'city', 'postcode'].includes(k)) {
      if (k === 'postcode') e.target.value = e.target.value.replace(/\D/g, '').slice(0, 4);
      draft.address[k] = e.target.value; if (k === 'postcode') renderZoneMsg();
    }
  });
  form.addEventListener('click', (e) => {
    const day = e.target.closest('[data-date]');
    if (day && !day.disabled) { draft.date = day.dataset.date; renderCalendar(); renderSlots(); $('#f-time-set').scrollIntoView({ block: 'nearest', behavior: 'smooth' }); $(`[data-date="${draft.date}"]`)?.focus(); }
    const nav = e.target.closest('[data-cal]');
    if (nav) { const [y, m] = calMonth.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 + Number(nav.dataset.cal), 1)); calMonth = d.toISOString().slice(0, 7); renderCalendar(); }
    const slot = e.target.closest('[data-slot]');
    if (slot && !slot.disabled) { draft.slot = slot.dataset.slot; renderSlots(); $(`[data-slot="${draft.slot}"]`)?.focus(); }
    if (e.target.closest('a[data-close]')) $('#cb-fulfil').close();
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const err = $('#f-error');
    const l = state.settings.locations.find((x) => x.id === draft.locationId);
    let problem = '';
    if (!l) problem = 'Choose a location.';
    else if (draft.mode === 'delivery' && (!draft.address.line1.trim() || !draft.address.city.trim())) problem = 'Enter your street address and city.';
    else if (draft.mode === 'delivery' && !l.delivery.zones.some((z) => z.postcodes.includes(draft.address.postcode))) problem = 'Enter a postcode inside our delivery area.';
    // Date/time are optional to save (customers can browse first) but required for checkout.
    if (problem) { err.textContent = problem; err.hidden = false; return; }
    const changedLoc = draft.locationId !== state.fulfilment.locationId;
    state.fulfilment = draft; save(); $('#cb-fulfil').close(); renderAll();
    if (changedLoc && computeTotals().hasWarn) toast('Some basket items aren’t available from this location.');
    if (pendingCheckout) { pendingCheckout = false; if (!fulfilmentMissing()) startCheckout(); }
  });
}

// ---------------------------------------------------------------- checkout
let pendingCheckout = false;
let lastQuote = null;
function newKey() { const a = new Uint8Array(16); crypto.getRandomValues(a); return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join(''); }

function startCheckout() {
  const t = computeTotals();
  if (!state.cart.length) return;
  const missing = fulfilmentMissing();
  if (missing) { pendingCheckout = true; closeDrawer(); openFulfil(missing); return; }
  if (t.hasWarn || t.subtotal < t.minimum) { openDrawerIfMobile(); return; }
  closeDrawer();
  showCheckout(true);
  history.pushState({ view: 'checkout' }, '', '#checkout');
}
function openDrawerIfMobile() { if (matchMedia('(max-width: 900px)').matches) openDrawer(); }

function showCheckout(on) {
  $('#cb-shop').hidden = on; $('.cb-intro').hidden = on; $('#cb-checkout').hidden = !on; $('#enquiry').hidden = on;
  renderBasket();
  window.scrollTo({ top: 0 });
  if (on) {
    state.checkout = { key: state.checkout.key || newKey(), ref: null }; save();
    fillCheckout(); $('#cb-checkout-title').focus({ preventScroll: true }); refreshQuote();
  }
}
window.addEventListener('popstate', () => showCheckout(location.hash === '#checkout' && state.cart.length > 0));

function fillCheckout() {
  const c = state.customer, f = state.fulfilment, l = loc();
  for (const [id, k] of [['co-name', 'name'], ['co-company', 'company'], ['co-email', 'email'], ['co-phone', 'phone'], ['co-billing', 'billingName'], ['co-po', 'poNumber'], ['co-instructions', 'instructions'], ['co-dietary', 'dietaryNotes']]) {
    if (c[k] && !$('#' + id).value) $('#' + id).value = c[k];
  }
  const isDel = f.mode === 'delivery';
  $('#co-fulfil-legend').textContent = isDel ? 'Delivery' : 'Collection';
  $('#co-instructions-field').hidden = !isDel;
  $('#co-fulfil-summary').innerHTML = `<strong>${isDel ? 'Delivery to' : 'Collect from'}:</strong> ${esc(isDel ? addressText(f.address) : `${l.storeName}, ${l.collection.pickupPoint || l.address}`)}<br>
    <strong>When:</strong> ${esc(fmtDate(f.date, true))}, ${esc(slotLabel(f.slot))} <button type="button" class="cb-link-btn" data-open="date">Change</button>`;
}

async function refreshQuote() {
  const body = $('#cb-summary-body'), pay = $('#cb-pay'), errBox = $('#cb-checkout-error');
  pay.disabled = true;
  try {
    const q = await api('?action=quote', { method: 'POST', body: { cart: state.cart.map(({ productId, qty, options, note }) => ({ productId, qty, options, note })), fulfilment: state.fulfilment } });
    lastQuote = q;
    const errs = new Map(q.itemErrors.map((e) => [e.index, e.message]));
    body.innerHTML = q.lines.map((l) => `<div class="cb-sum-line"><span>${l.qty} × ${esc(l.name)}${l.options.length ? `<small>${esc(l.options.map((o) => o.name).join(', '))}</small>` : ''}${l.note ? `<small>Note: ${esc(l.note)}</small>` : ''}${errs.has(l.index) ? `<span class="cb-sum-err">${esc(errs.get(l.index))}</span>` : ''}</span><span>${money(l.lineCents)}</span></div>`).join('')
      + q.itemErrors.filter((e) => !q.lines.some((l) => l.index === e.index)).map((e) => `<div class="cb-sum-line"><span class="cb-sum-err">${esc(e.message)}</span></div>`).join('')
      + `<table class="cb-totals" style="margin-top:10px"><tr><td>Subtotal</td><td>${money(q.subtotalCents)}</td></tr>
        ${state.fulfilment.mode === 'delivery' ? `<tr><td>Delivery${q.zone ? ` (${esc(q.zone.name)})` : ''}</td><td>${q.deliveryCents ? money(q.deliveryCents) : 'Free'}</td></tr>` : ''}
        <tr class="cb-total"><td>Total (NZD)</td><td>${money(q.totalCents)}</td></tr><tr class="cb-gst"><td>Includes GST</td><td>${money(q.gstCents)}</td></tr></table>`;
    const problem = q.itemErrors[0]?.message || q.fulfilmentError?.message || q.minimumError?.message;
    if (problem) { errBox.innerHTML = esc(problem) + (q.fulfilmentError ? ' <button type="button" class="cb-link-btn" data-open="' + (q.fulfilmentError.field === 'slot' ? 'time' : q.fulfilmentError.field === 'date' ? 'date' : 'location') + '">Update details</button>' : ' <button type="button" class="cb-link-btn" id="cb-err-back">Edit basket</button>'); errBox.hidden = false; }
    else errBox.hidden = true;
    pay.disabled = !q.ok;
    pay.textContent = `Pay ${money(q.totalCents)} securely`;
  } catch (e) {
    body.innerHTML = `<p class="cb-form-error">${esc(e.message)} <button type="button" class="cb-link-btn" id="cb-quote-retry">Try again</button></p>`;
  }
}

function initCheckoutEvents() {
  $('#cb-back').addEventListener('click', () => history.back());
  $('#cb-checkout').addEventListener('click', (e) => {
    if (e.target.closest('#cb-quote-retry')) refreshQuote();
    if (e.target.closest('#cb-err-back')) history.back();
    if (e.target.closest('#cb-terms-link')) { e.preventDefault(); $('#cb-terms').hidden = !$('#cb-terms').hidden; }
  });
  $('#cb-checkout-form').addEventListener('input', (e) => {
    const k = e.target.name; if (k) { state.customer[k] = e.target.value; save(); }
  });
  $('#cb-checkout-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const form = e.currentTarget, errBox = $('#cb-checkout-error'), pay = $('#cb-pay');
    if (!form.reportValidity()) return;
    if (pay.disabled) return;
    pay.disabled = true; const label = pay.textContent; pay.textContent = 'Starting secure payment…';
    const v = (n) => form.elements[n].value.trim();
    try {
      const r = await api('?action=checkout', { method: 'POST', body: {
        idempotencyKey: state.checkout.key, acceptTerms: $('#co-terms').checked,
        cart: state.cart.map(({ productId, qty, options, note }) => ({ productId, qty, options, note })),
        fulfilment: state.fulfilment,
        customer: { name: v('name'), company: v('company'), email: v('email'), phone: v('phone'), billingName: v('billingName'), poNumber: v('poNumber') },
        instructions: state.fulfilment.mode === 'delivery' ? v('instructions') : '', dietaryNotes: v('dietaryNotes'),
      } });
      state.checkout.ref = r.ref; save();
      location.href = r.url;
    } catch (err) {
      if (err.code === 'checkout_expired') { state.checkout.key = newKey(); save(); }
      errBox.textContent = err.message; errBox.hidden = false; errBox.scrollIntoView({ block: 'center', behavior: 'smooth' });
      pay.disabled = false; pay.textContent = label;
      if (['slot_unavailable', 'slot_required', 'date_required'].includes(err.code)) { loadAvailability.cache = null; state.fulfilment.slot = null; save(); renderAll(); fillCheckout(); }
      if (['slot_unavailable', 'slot_required', 'date_required', 'outside_zone', 'cart_invalid', 'below_minimum'].includes(err.code)) refreshQuote();
    }
  });
}

// Returning from Stripe without paying.
async function handleReturn() {
  const qs = new URLSearchParams(location.search);
  if (qs.get('checkout') !== 'cancelled') return;
  const ref = qs.get('ref');
  if (ref && state.checkout.key) await api('?action=cancel', { method: 'POST', body: { ref, idempotencyKey: state.checkout.key } }).catch(() => {});
  state.checkout = { key: null, ref: null }; save();
  const n = $('#cb-notice'); n.textContent = 'Payment cancelled. Your basket is saved, so you can check out again whenever you’re ready.'; n.hidden = false;
  history.replaceState(null, '', location.pathname);
}

// ---------------------------------------------------------------- wiring
function renderAll() {
  if (!state.menu) return;
  renderConfig(); renderCatalogue(); renderBasket();
}

document.addEventListener('click', (e) => {
  const opener = e.target.closest('[data-open]');
  if (opener && state.settings) { e.preventDefault(); closeDrawer(); openFulfil(opener.dataset.open); return; }
  const quick = e.target.closest('[data-quick-add]');
  if (quick) {
    const p = product(quick.dataset.quickAdd);
    if (needsChoice(p)) return openProduct(p.id);
    return addToCart(p, p.minQty || 1, defaultOptions(p));
  }
  const op = e.target.closest('[data-open-product]');
  if (op) openProduct(op.dataset.openProduct);
});

async function init() {
  initChrome();
  load();
  initBasketEvents(); initFulfilEvents(); initCheckoutEvents();
  try {
    const data = await api('?action=menu');
    state.menu = { categories: data.categories, products: data.products };
    state.settings = data.settings;
  } catch (e) {
    $('#cb-catalogue').innerHTML = `<div class="cb-error-state"><h2>Our catering menu didn’t load.</h2><p>${esc(e.code === 'not_configured' ? 'Online ordering isn’t switched on yet.' : 'Please check your connection and try again.')} You can still <a href="#enquiry" style="text-decoration:underline">send us an enquiry</a>.</p><p><button type="button" class="btn" onclick="location.reload()">Try again</button></p></div>`;
    $('#cb-basket').hidden = true; $('.cb-nav').hidden = true;
    return;
  }
  $('#cb-banner').hidden = !state.settings.showPlaceholderBanner;
  if (state.fulfilment.locationId && !loc()) state.fulfilment.locationId = null;
  // Drop stale date/slot: re-validated against live availability when the dialog opens or at checkout.
  if (state.fulfilment.date && state.fulfilment.date < new Date().toISOString().slice(0, 10)) { state.fulfilment.date = null; state.fulfilment.slot = null; }
  if (state.fulfilment.locationId) loadAvailability(state.fulfilment).then((a) => { state.availability = a; const d = a.dates.find((x) => x.date === state.fulfilment.date); if (state.fulfilment.date && !d?.slots.some((s) => s.start === state.fulfilment.slot && s.available)) { state.fulfilment.slot = null; } save(); renderConfig(); renderBasket(); }).catch(() => {});
  $('#cb-loading')?.remove();
  renderAll();
  await handleReturn();
  if (location.hash === '#checkout' && state.cart.length) showCheckout(true);
  else if (location.hash.startsWith('#cat-')) document.getElementById(location.hash.slice(1))?.scrollIntoView();
}
init();
