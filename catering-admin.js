// Oat Bros catering admin. Talks to /api/catering-admin?action=… (cookie session).
const API = '/api/catering-admin';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = (c) => '$' + ((c || 0) / 100).toFixed(2);
const STATUS_LABEL = { pending_payment: 'Awaiting payment', paid: 'New (paid)', confirmed: 'Confirmed', preparing: 'Preparing', ready: 'Ready', delivered: 'Delivered', completed: 'Completed', cancelled: 'Cancelled', abandoned: 'Abandoned', payment_failed: 'Payment failed' };
const TEAM = ['paid', 'confirmed', 'preparing', 'ready', 'delivered', 'completed', 'cancelled'];
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

const todayNZ = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland' }).format(new Date());
const addDays = (d, n) => { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10); };
const fmtDate = (d) => { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString('en-NZ', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }); };
const fmtTime = (t) => { const [h, m] = t.split(':').map(Number); return `${((h + 11) % 12) + 1}${m ? ':' + String(m).padStart(2, '0') : ''}${h < 12 ? 'am' : 'pm'}`; };

async function api(path, opts = {}) {
  const r = await fetch(API + path, { credentials: 'same-origin', ...opts, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'oatbros-admin', ...(opts.headers || {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const d = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== '?action=login') { showLogin(); throw new Error('Signed out'); }
  if (!r.ok) throw new Error(d.message || `Error ${r.status}`);
  return d;
}
function toast(msg) { const t = $('#adm-toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2800); }

let settings = null, menu = null, menuDirty = false, settingsDirty = false;
const locName = (id) => settings?.locations.find((l) => l.id === id)?.name || id;

// ---------------------------------------------------------------- auth + tabs
function showLogin() {
  $('#adm-login').hidden = false; $('#adm-tabs').hidden = true; $('#adm-logout').hidden = true;
  $$('[id^=tab-]').forEach((s) => (s.hidden = true));
  $('#adm-pw').focus();
}
$('#adm-login-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const err = $('#adm-login-error'); err.hidden = true;
  try { await api('?action=login', { method: 'POST', body: { password: $('#adm-pw').value } }); $('#adm-pw').value = ''; start(); }
  catch (x) { err.textContent = x.message; err.hidden = false; }
});
$('#adm-logout').addEventListener('click', async () => { await api('?action=logout', { method: 'POST' }).catch(() => {}); showLogin(); });

function setTab(name) {
  if ((menuDirty || settingsDirty) && !confirmLeave()) return;
  $$('#adm-tabs button').forEach((b) => { if (b.dataset.tab === name) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
  $$('[id^=tab-]').forEach((s) => (s.hidden = s.id !== 'tab-' + name));
  history.replaceState(null, '', '#' + name);
  ({ orders: loadOrders, production: loadProduction, menu: loadMenu, settings: loadSettings })[name]();
}
function confirmLeave() { return window.confirm('You have unsaved changes. Leave without saving?'); }
$('#adm-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) setTab(b.dataset.tab); });
window.addEventListener('beforeunload', (e) => { if (menuDirty || settingsDirty) { e.preventDefault(); e.returnValue = ''; } });

async function start() {
  $('#adm-login').hidden = true; $('#adm-tabs').hidden = false; $('#adm-logout').hidden = false;
  settings = (await api('?action=settings')).settings;
  const opts = settings.locations.map((l) => `<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('');
  $('#o-loc').innerHTML = '<option value="">All</option>' + opts;
  $('#p-loc').innerHTML = '<option value="">All</option>' + opts;
  $('#o-from').value = todayNZ(); $('#o-to').value = addDays(todayNZ(), 60); $('#p-date').value = todayNZ();
  const h = location.hash.slice(1);
  if (h.startsWith('order=')) { setTab('orders'); openOrder(h.slice(6)); }
  else setTab(['orders', 'production', 'menu', 'settings'].includes(h) ? h : 'orders');
}

// ---------------------------------------------------------------- orders
function orderQuery() {
  const q = new URLSearchParams({ status: $('#o-status').value, from: $('#o-from').value, to: $('#o-to').value });
  if ($('#o-loc').value) q.set('locationId', $('#o-loc').value);
  if ($('#o-search').value.trim()) q.set('search', $('#o-search').value.trim());
  return q;
}
async function loadOrders() {
  const t = $('#o-table');
  t.innerHTML = '<tbody><tr><td>Loading…</td></tr></tbody>';
  $('#o-export').href = `${API}?action=export&${orderQuery()}`;
  try {
    const { orders } = await api('?action=orders&' + orderQuery());
    $('#o-summary').textContent = `${orders.length} order${orders.length === 1 ? '' : 's'} · ${orders.reduce((s, o) => s + o.units, 0)} portions · ${money(orders.reduce((s, o) => s + o.totalCents, 0))}`;
    if (!orders.length) { t.innerHTML = '<tbody><tr><td>No orders match these filters.</td></tr></tbody>'; return; }
    let day = '';
    t.innerHTML = `<thead><tr><th>Time</th><th>Ref</th><th>Customer</th><th>Store · method</th><th>Items</th><th class="num">Total</th><th>Status</th></tr></thead><tbody>${orders.map((o) => {
      const head = o.date !== day ? `<tr class="adm-day"><td colspan="7">${esc(fmtDate(o.date))}</td></tr>` : '';
      day = o.date;
      return `${head}<tr>
        <td>${fmtTime(o.slotStart)}–${fmtTime(o.slotEnd)}</td>
        <td><button type="button" class="adm-link" data-order="${esc(o.ref)}">${esc(o.ref)}</button>${o.emailError ? ' <span class="adm-flag" title="Email failed">✉!</span>' : ''}${o.dietaryNotes ? ' <span class="adm-flag" title="Dietary notes">DIET</span>' : ''}</td>
        <td>${esc(o.customer.name)}${o.customer.company ? `<br><small>${esc(o.customer.company)}</small>` : ''}</td>
        <td>${esc(locName(o.locationId))} · ${o.mode === 'delivery' ? `Delivery<br><small>${esc(o.address?.suburb || o.address?.postcode || '')}</small>` : 'Collection'}</td>
        <td>${o.lines.map((l) => `${l.qty}× ${esc(l.name)}`).join('<br>')}</td>
        <td class="num">${money(o.totalCents)}</td>
        <td>${TEAM.includes(o.status) ? `<select data-status="${esc(o.ref)}" aria-label="Status for ${esc(o.ref)}">${TEAM.map((s) => `<option value="${s}" ${s === o.status ? 'selected' : ''}>${STATUS_LABEL[s]}</option>`).join('')}</select>` : `<span class="adm-pill st-${o.status}">${STATUS_LABEL[o.status]}</span>`}</td>
      </tr>`;
    }).join('')}</tbody>`;
  } catch (e) { t.innerHTML = `<tbody><tr><td class="adm-error">${esc(e.message)}</td></tr></tbody>`; }
}
['#o-loc', '#o-status', '#o-from', '#o-to'].forEach((s) => $(s).addEventListener('change', loadOrders));
$('#o-search').addEventListener('input', () => { clearTimeout(loadOrders.t); loadOrders.t = setTimeout(loadOrders, 300); });
$('#o-refresh').addEventListener('click', loadOrders);
$('#o-table').addEventListener('click', (e) => { const b = e.target.closest('[data-order]'); if (b) openOrder(b.dataset.order); });
$('#o-table').addEventListener('change', async (e) => {
  const sel = e.target.closest('[data-status]'); if (!sel) return;
  try { await api('?action=status', { method: 'POST', body: { ref: sel.dataset.status, status: sel.value } }); toast(`${sel.dataset.status} → ${STATUS_LABEL[sel.value]}`); }
  catch (x) { toast(x.message); loadOrders(); }
});

async function openOrder(ref) {
  const dlg = $('#adm-order');
  dlg.innerHTML = '<div class="adm-dlg-body">Loading…</div>'; dlg.showModal();
  try {
    const { order: o } = await api('?action=order&ref=' + encodeURIComponent(ref));
    const a = o.address || {};
    dlg.innerHTML = `<div class="adm-dlg-head"><h2>${esc(o.ref)} · ${money(o.totalCents)}</h2><button class="adm-btn" data-close>Close</button></div>
    <div class="adm-dlg-body">
      ${o.emailError ? `<p class="adm-note">Email problem: ${esc(o.emailError)}</p>` : ''}
      <dl class="adm-kv">
        <dt>Status</dt><dd><span class="adm-pill st-${o.status}">${STATUS_LABEL[o.status]}</span></dd>
        <dt>${o.mode === 'delivery' ? 'Delivery' : 'Collection'}</dt><dd>${esc(fmtDate(o.date))}, ${fmtTime(o.slotStart)}–${fmtTime(o.slotEnd)} · ${esc(locName(o.locationId))}</dd>
        ${o.mode === 'delivery' ? `<dt>Address</dt><dd>${esc([a.line1, a.line2, a.suburb, a.city, a.postcode].filter(Boolean).join(', '))}</dd>` : ''}
        ${o.instructions ? `<dt>Instructions</dt><dd>${esc(o.instructions)}</dd>` : ''}
        ${o.dietaryNotes ? `<dt>Dietary notes</dt><dd><strong>${esc(o.dietaryNotes)}</strong></dd>` : ''}
        <dt>Customer</dt><dd>${esc(o.customer.name)}${o.customer.company ? ', ' + esc(o.customer.company) : ''}<br><a href="mailto:${esc(o.customer.email)}">${esc(o.customer.email)}</a> · <a href="tel:${esc(o.customer.phone)}">${esc(o.customer.phone)}</a></dd>
        ${o.customer.poNumber ? `<dt>PO number</dt><dd>${esc(o.customer.poNumber)}</dd>` : ''}
        ${o.customer.billingName ? `<dt>Invoice name</dt><dd>${esc(o.customer.billingName)}</dd>` : ''}
        ${o.billing?.address ? `<dt>Card billing</dt><dd>${esc(o.billing.name || '')} ${esc(Object.values(o.billing.address).filter(Boolean).join(', '))}</dd>` : ''}
        <dt>Stripe</dt><dd>${o.stripePaymentIntent ? esc(o.stripePaymentIntent) : '—'}</dd>
      </dl>
      <h3>Items (${o.units} portions)</h3>
      <table class="adm-table"><tbody>${o.lines.map((l) => `<tr><td>${l.qty} × <strong>${esc(l.name)}</strong>${l.options.length ? `<br><small>${esc(l.options.map((x) => x.name).join(', '))}</small>` : ''}${l.note ? `<br><small>Note: ${esc(l.note)}</small>` : ''}</td><td class="num">${money(l.lineCents)}</td></tr>`).join('')}
      <tr><td>Subtotal</td><td class="num">${money(o.subtotalCents)}</td></tr>${o.mode === 'delivery' ? `<tr><td>Delivery</td><td class="num">${money(o.deliveryCents)}</td></tr>` : ''}
      <tr><td><strong>Total</strong> (GST ${money(o.gstCents)})</td><td class="num"><strong>${money(o.totalCents)}</strong></td></tr></tbody></table>
      <h3>History</h3>
      <div>${o.history.map((h) => `${new Date(h.at).toLocaleString('en-NZ', { timeZone: 'Pacific/Auckland', dateStyle: 'medium', timeStyle: 'short' })}: ${esc(STATUS_LABEL[h.status] || h.status)} <small>(${esc(h.by)})</small>${h.note ? ` · ${esc(h.note)}` : ''}`).join('<br>')}</div>
    </div>
    <div class="adm-dlg-foot">${TEAM.includes(o.status) ? TEAM.filter((s) => s !== o.status).map((s) => `<button class="adm-btn${s === 'cancelled' ? ' adm-danger' : ''}" data-set="${s}">${STATUS_LABEL[s]}</button>`).join('') : ''}
      ${TEAM.includes(o.status) ? '<button class="adm-btn" data-resend>Resend emails</button>' : ''}</div>`;
    dlg.onclick = async (e) => {
      if (e.target === dlg || e.target.closest('[data-close]')) { dlg.close(); history.replaceState(null, '', '#orders'); return; }
      const set = e.target.closest('[data-set]');
      if (set) {
        if (set.dataset.set === 'cancelled' && !confirm('Cancel this order? Refunds must be issued separately in the Stripe dashboard.')) return;
        try { await api('?action=status', { method: 'POST', body: { ref: o.ref, status: set.dataset.set } }); toast('Status updated'); openOrder(o.ref); loadOrders(); } catch (x) { toast(x.message); }
      }
      if (e.target.closest('[data-resend]')) {
        try { const r = await api('?action=resend', { method: 'POST', body: { ref: o.ref } }); toast(r.sent ? 'Emails sent' : 'Email failed: ' + (r.errors || []).join('; ')); } catch (x) { toast(x.message); }
      }
    };
  } catch (e) { dlg.innerHTML = `<div class="adm-dlg-body adm-error">${esc(e.message)} <button class="adm-btn" onclick="this.closest('dialog').close()">Close</button></div>`; }
}

// ---------------------------------------------------------------- production
async function loadProduction() {
  const body = $('#p-body');
  body.innerHTML = 'Loading…';
  const q = new URLSearchParams({ date: $('#p-date').value });
  if ($('#p-loc').value) q.set('locationId', $('#p-loc').value);
  try {
    const d = await api('?action=production&' + q);
    const locs = $('#p-loc').value ? [$('#p-loc').value] : settings.locations.map((l) => l.id);
    body.innerHTML = `<h1 style="margin:0 0 4px;font-size:22px">Production for ${esc(fmtDate(d.date))}${$('#p-loc').value ? ' · ' + esc(locName($('#p-loc').value)) : ''}</h1>
      <p class="adm-summary">${d.totals.orders} order${d.totals.orders === 1 ? "" : "s"} · <span class="adm-big" style="font-size:18px">${d.totals.units}</span> portions (excludes cancelled; includes all paid statuses)</p>
      <div class="adm-prod"><div><h2>Make list</h2>
      ${d.items.length ? `<div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>Item</th><th class="num">Qty</th>${locs.length > 1 ? locs.map((l) => `<th class="num">${esc(locName(l))}</th>`).join('') : ''}<th class="num">Portions</th></tr></thead><tbody>
        ${d.items.map((i) => `<tr><td><strong>${esc(i.name)}</strong>${i.options ? `<br><small>${esc(i.options)}</small>` : ''}</td><td class="num"><strong>${i.qty}</strong> <small>${esc(i.unitLabel.replace(/^per /, ''))}</small></td>${locs.length > 1 ? locs.map((l) => `<td class="num">${i.byLocation[l] || ''}</td>`).join('') : ''}<td class="num">${i.units}</td></tr>`).join('')}
      </tbody></table></div>` : '<p>No paid orders for this day.</p>'}</div>
      <div><h2>Run sheet</h2>${d.schedule.length ? `<div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>Time</th><th>Order</th><th>Where</th></tr></thead><tbody>
        ${d.schedule.map((s) => `<tr><td>${fmtTime(s.slotStart)}</td><td><button class="adm-link" data-order="${esc(s.ref)}">${esc(s.ref)}</button> ${esc(s.company || s.name)}<br><small>${s.units} portions · <span class="adm-pill st-${s.status}">${STATUS_LABEL[s.status]}</span></small>${s.dietaryNotes ? `<br><span class="adm-flag">Dietary:</span> ${esc(s.dietaryNotes)}` : ''}</td><td>${esc(locName(s.locationId))} · ${s.mode === 'delivery' ? 'Delivery ' + esc(s.suburb) : 'Collection'}</td></tr>`).join('')}
      </tbody></table></div>` : '<p>Nothing scheduled.</p>'}</div></div>`;
  } catch (e) { body.innerHTML = `<p class="adm-error">${esc(e.message)}</p>`; }
}
$('#p-date').addEventListener('change', loadProduction);
$('#p-loc').addEventListener('change', loadProduction);
$('#p-prev').addEventListener('click', () => { $('#p-date').value = addDays($('#p-date').value, -1); loadProduction(); });
$('#p-next').addEventListener('click', () => { $('#p-date').value = addDays($('#p-date').value, 1); loadProduction(); });
$('#p-body').addEventListener('click', (e) => { const b = e.target.closest('[data-order]'); if (b) openOrder(b.dataset.order); });

// ---------------------------------------------------------------- menu
function markMenuDirty() { menuDirty = true; $('#m-dirty').hidden = false; }
async function loadMenu() {
  if (!menuDirty) menu = (await api('?action=menu')).menu;
  renderMenu();
}
function renderMenu() {
  const locs = settings.locations;
  $('#m-body').innerHTML = menu.categories.map((c, ci) => {
    const items = menu.products.filter((p) => p.categoryId === c.id);
    return `<div class="adm-cat" data-cat="${ci}">
      <div class="adm-cat-head">
        <input type="text" value="${esc(c.name)}" data-cat-name aria-label="Category name">
        <label class="adm-check"><input type="checkbox" data-cat-active ${c.active !== false ? 'checked' : ''}> Shown</label>
        <button class="adm-btn" data-cat-move="-1" ${ci === 0 ? 'disabled' : ''} aria-label="Move up">↑</button>
        <button class="adm-btn" data-cat-move="1" ${ci === menu.categories.length - 1 ? 'disabled' : ''} aria-label="Move down">↓</button>
        ${items.length ? '' : '<button class="adm-btn adm-danger" data-cat-del>Delete empty category</button>'}
      </div>
      <div class="adm-table-wrap"><table class="adm-table"><thead><tr><th>On sale</th><th>Product</th><th class="num">Price (incl GST)</th><th>Min</th>${locs.map((l) => `<th>${esc(l.name)}</th>`).join('')}<th></th></tr></thead><tbody>
      ${items.map((p) => { const pi = menu.products.indexOf(p); return `<tr data-p="${pi}">
        <td><input type="checkbox" data-f="available" ${p.available ? 'checked' : ''} aria-label="${esc(p.name)} available"></td>
        <td><strong>${esc(p.name)}</strong><br><small>${esc(p.serves || '')}${p.packSize > 1 ? ` · pack of ${p.packSize}` : ''}${p.optionGroups?.length ? ` · ${p.optionGroups.length} option group(s)` : ''}</small></td>
        <td class="num">$<input class="adm-price" type="number" min="0" step="0.01" value="${(p.priceCents / 100).toFixed(2)}" data-f="price" aria-label="${esc(p.name)} price"></td>
        <td>${p.minQty || 1}</td>
        ${locs.map((l) => `<td><input type="checkbox" data-loc="${esc(l.id)}" ${!p.locations || p.locations.includes(l.id) ? 'checked' : ''} aria-label="${esc(p.name)} at ${esc(l.name)}"></td>`).join('')}
        <td><button class="adm-link" data-edit>Edit</button></td></tr>`; }).join('') || `<tr><td colspan="${5 + locs.length}">No products.</td></tr>`}
      </tbody></table></div></div>`;
  }).join('');
}
$('#m-body').addEventListener('change', (e) => {
  const row = e.target.closest('[data-p]');
  const cat = menu.categories[e.target.closest('[data-cat]')?.dataset.cat];
  if (row) {
    const p = menu.products[row.dataset.p];
    if (e.target.dataset.f === 'available') p.available = e.target.checked;
    if (e.target.dataset.f === 'price') p.priceCents = Math.round(parseFloat(e.target.value || '0') * 100);
    if (e.target.dataset.loc) {
      const set = new Set(p.locations || settings.locations.map((l) => l.id));
      e.target.checked ? set.add(e.target.dataset.loc) : set.delete(e.target.dataset.loc);
      p.locations = [...set];
    }
    markMenuDirty();
  } else if (cat) {
    if (e.target.matches('[data-cat-name]')) cat.name = e.target.value.trim();
    if (e.target.matches('[data-cat-active]')) cat.active = e.target.checked;
    markMenuDirty();
  }
});
$('#m-body').addEventListener('click', (e) => {
  const ci = e.target.closest('[data-cat]')?.dataset.cat;
  const mv = e.target.closest('[data-cat-move]');
  if (mv) { const i = +ci, j = i + +mv.dataset.catMove; [menu.categories[i], menu.categories[j]] = [menu.categories[j], menu.categories[i]]; markMenuDirty(); renderMenu(); }
  if (e.target.closest('[data-cat-del]')) { menu.categories.splice(+ci, 1); markMenuDirty(); renderMenu(); }
  if (e.target.closest('[data-edit]')) editProduct(+e.target.closest('[data-p]').dataset.p);
});
$('#m-add').addEventListener('click', () => editProduct(null));
$('#m-add-cat').addEventListener('click', () => {
  const name = prompt('New category name'); if (!name) return;
  const id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'category-' + Date.now();
  menu.categories.push({ id, name, active: true }); markMenuDirty(); renderMenu();
});
$('#m-save').addEventListener('click', async () => {
  try { menu = (await api('?action=menu', { method: 'POST', body: { menu } })).menu; menuDirty = false; $('#m-dirty').hidden = true; renderMenu(); toast('Menu saved. Live on the site within ~30 seconds.'); }
  catch (x) { toast(x.message); }
});

function editProduct(index) {
  const isNew = index === null;
  const p = isNew ? { id: '', categoryId: menu.categories[0]?.id, name: '', description: '', priceCents: 0, unitLabel: 'per bowl', serves: 'Serves 1', packSize: 1, minQty: 1, qtyStep: 1, maxQty: 500, dietary: [], allergens: [], image: '', available: false, locations: settings.locations.map((l) => l.id), optionGroups: [] } : structuredClone(menu.products[index]);
  const dlg = $('#adm-product');
  dlg.innerHTML = `<form method="dialog" id="pf"><div class="adm-dlg-head"><h2>${isNew ? 'New product' : esc(p.name)}</h2><button type="button" class="adm-btn" data-close>Close</button></div>
  <div class="adm-dlg-body adm-form-grid">
    <label class="full">Name<input name="name" value="${esc(p.name)}" required></label>
    <label>ID <span class="adm-help">lowercase, used internally${isNew ? '' : '; can’t change'}</span><input name="id" value="${esc(p.id)}" ${isNew ? '' : 'readonly'} pattern="[a-z0-9-]+" required></label>
    <label>Category<select name="categoryId">${menu.categories.map((c) => `<option value="${esc(c.id)}" ${c.id === p.categoryId ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>
    <label class="full">Description<textarea name="description" rows="2">${esc(p.description)}</textarea></label>
    <label>Price incl GST ($)<input name="price" type="number" step="0.01" min="0" value="${(p.priceCents / 100).toFixed(2)}"></label>
    <label>Unit label<input name="unitLabel" value="${esc(p.unitLabel || '')}" placeholder="per bowl"></label>
    <label>Serving / quantity text<input name="serves" value="${esc(p.serves || '')}" placeholder="Serves 10 / Box of 10"></label>
    <label>Portions per unit <span class="adm-help">for multipacks; used in kitchen totals and capacity</span><input name="packSize" type="number" min="1" value="${p.packSize || 1}"></label>
    <label>Minimum quantity<input name="minQty" type="number" min="1" value="${p.minQty || 1}"></label>
    <label>Quantity step<input name="qtyStep" type="number" min="1" value="${p.qtyStep || 1}"></label>
    <label>Maximum per order<input name="maxQty" type="number" min="1" value="${p.maxQty || 500}"></label>
    <label>Image path or URL<input name="image" value="${esc(p.image || '')}" placeholder="/oat-bros-bowl-2.jpg"></label>
    <label>Dietary tags <span class="adm-help">comma separated: V, VG, GF, DF, NF</span><input name="dietary" value="${esc((p.dietary || []).join(', '))}"></label>
    <label>Allergens <span class="adm-help">comma separated</span><input name="allergens" value="${esc((p.allergens || []).join(', '))}"></label>
    <label class="adm-check full"><input type="checkbox" name="available" ${p.available ? 'checked' : ''}> Available to order</label>
    <label class="full">Options &amp; extras (JSON) <span class="adm-help">Each group: {"id","name","type":"single"|"multi","required",min,max,"options":[{"id","name","priceDeltaCents","available"}]}</span>
      <textarea name="optionGroups" rows="8" spellcheck="false" style="font-family:ui-monospace,Menlo,monospace;font-size:12px">${esc(JSON.stringify(p.optionGroups || [], null, 2))}</textarea></label>
    <p class="adm-error full" id="pf-err" hidden></p>
  </div>
  <div class="adm-dlg-foot"><button class="adm-btn adm-primary" type="submit">Apply</button>${isNew ? '' : '<button class="adm-btn adm-danger" type="button" data-del>Delete product</button>'}<span class="adm-help">Then click “Save menu” to publish.</span></div></form>`;
  dlg.showModal();
  const f = $('#pf', dlg);
  dlg.onclick = (e) => {
    if (e.target === dlg || e.target.closest('[data-close]')) dlg.close();
    if (e.target.closest('[data-del]') && confirm(`Delete ${p.name}? Existing orders keep their details.`)) { menu.products.splice(index, 1); markMenuDirty(); renderMenu(); dlg.close(); }
  };
  f.onsubmit = (e) => {
    e.preventDefault();
    const v = (n) => f.elements[n].value.trim();
    const list = (n) => v(n).split(',').map((x) => x.trim()).filter(Boolean);
    try {
      const groups = JSON.parse(v('optionGroups') || '[]');
      if (!Array.isArray(groups)) throw new Error('Options must be a JSON list.');
      const id = v('id');
      if (!/^[a-z0-9-]+$/.test(id)) throw new Error('ID must be lowercase letters, numbers and dashes.');
      if (isNew && menu.products.some((x) => x.id === id)) throw new Error('That ID is already used.');
      Object.assign(p, { id, name: v('name'), categoryId: v('categoryId'), description: v('description'), priceCents: Math.round(parseFloat(v('price') || '0') * 100),
        unitLabel: v('unitLabel'), serves: v('serves'), packSize: +v('packSize') || 1, minQty: +v('minQty') || 1, qtyStep: +v('qtyStep') || 1, maxQty: +v('maxQty') || 500,
        image: v('image') || null, dietary: list('dietary'), allergens: list('allergens'), available: f.elements.available.checked, optionGroups: groups });
      delete p.placeholder;
      if (isNew) menu.products.push(p); else menu.products[index] = p;
      markMenuDirty(); renderMenu(); dlg.close();
    } catch (x) { const err = $('#pf-err', dlg); err.textContent = x.message.startsWith('Unexpected') ? 'Options JSON is not valid.' : x.message; err.hidden = false; }
  };
}

// ---------------------------------------------------------------- settings
function markSettingsDirty() { settingsDirty = true; $('#s-dirty').hidden = false; }
async function loadSettings() {
  if (!settingsDirty) settings = (await api('?action=settings')).settings;
  renderSettings();
}
const hoursText = (wins) => (wins || []).map(([a, b]) => `${a}-${b}`).join(', ');
const parseHours = (t) => t.split(',').map((s) => s.trim()).filter(Boolean).map((s) => s.split('-').map((x) => x.trim()));
const dollars = (c) => ((c || 0) / 100).toFixed(2);
const cents = (v) => Math.round(parseFloat(v || '0') * 100);
const lines = (t) => t.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);

function modeBlock(l, li, m) {
  const c = l[m] || {};
  return `<h3>${m === 'delivery' ? 'Delivery' : 'Collection'}</h3>
  <div class="adm-form-grid">
    <label class="adm-check full"><input type="checkbox" data-k="${li}.${m}.enabled" ${c.enabled ? 'checked' : ''}> Offer ${m}</label>
    <label>Minimum order ($)<input type="number" step="0.01" data-k="${li}.${m}.minOrderCents" data-money value="${dollars(c.minOrderCents)}"></label>
    <label>Advance notice (hours)<input type="number" min="0" data-k="${li}.${m}.leadTimeHours" data-num value="${c.leadTimeHours ?? 24}"></label>
    <label>Cut-off: days before<input type="number" min="0" data-k="${li}.${m}.cutoff.daysBefore" data-num value="${c.cutoff?.daysBefore ?? 1}"></label>
    <label>Cut-off time (NZ)<input type="time" data-k="${li}.${m}.cutoff.time" value="${esc(c.cutoff?.time || '14:00')}"></label>
    <label>Slot length (minutes)<input type="number" min="10" step="5" data-k="${li}.${m}.slotMinutes" data-num value="${c.slotMinutes || 30}"></label>
    ${m === 'collection' ? `<label class="full">Pickup instructions<input data-k="${li}.collection.pickupPoint" value="${esc(c.pickupPoint || '')}"></label>` : ''}
    <div class="full adm-field">Hours <span class="adm-help">e.g. 07:00-11:00 (comma-separate multiple windows; blank = closed)</span>
      <div class="adm-hours">${DAYS.map((d) => `<label>${d}<input data-hours="${li}.${m}.${d}" value="${esc(hoursText(c.hours?.[d]))}"></label>`).join('')}</div></div>
  </div>
  ${m === 'delivery' ? `<div class="adm-field" style="margin-top:12px">Delivery zones</div>${(c.zones || []).map((z, zi) => `<div class="adm-zone adm-form-grid">
      <label>Zone name<input data-zone="${li}.${zi}.name" value="${esc(z.name)}"></label>
      <label>Delivery fee ($)<input type="number" step="0.01" data-zone="${li}.${zi}.feeCents" data-money value="${dollars(z.feeCents)}"></label>
      <label>Free delivery over ($, blank = never)<input type="number" step="0.01" data-zone="${li}.${zi}.freeOverCents" data-money data-nullable value="${z.freeOverCents ? dollars(z.freeOverCents) : ''}"></label>
      <label>Zone minimum order ($)<input type="number" step="0.01" data-zone="${li}.${zi}.minOrderCents" data-money value="${dollars(z.minOrderCents)}"></label>
      <label class="full">Postcodes <span class="adm-help">space or comma separated</span><textarea rows="2" data-zone="${li}.${zi}.postcodes">${esc((z.postcodes || []).join(' '))}</textarea></label>
      <div class="full"><button type="button" class="adm-btn adm-danger" data-zone-del="${li}.${zi}">Remove zone</button></div></div>`).join('')}
    <button type="button" class="adm-btn" data-zone-add="${li}">Add zone</button>` : ''}`;
}

function renderSettings() {
  const s = settings;
  $('#s-form').innerHTML = `
  <div class="adm-card"><h2>General</h2><div class="adm-form-grid">
    <label class="adm-check"><input type="checkbox" data-k="orderingEnabled" ${s.orderingEnabled !== false ? 'checked' : ''}> Online ordering on</label>
    <label class="adm-check"><input type="checkbox" data-k="showPlaceholderBanner" ${s.showPlaceholderBanner ? 'checked' : ''}> Show "test mode / placeholder prices" banner</label>
    <label>Book up to (days ahead)<input type="number" min="1" data-k="maxDaysAhead" data-num value="${s.maxDaysAhead || 60}"></label>
    <label>Slot hold while paying (minutes, min 30)<input type="number" min="30" data-k="checkoutHoldMinutes" data-num value="${s.checkoutHoldMinutes || 30}"></label>
    <label class="full">Public holidays (closed, all stores) <span class="adm-help">YYYY-MM-DD, one per line</span><textarea rows="4" data-list="publicHolidays">${esc((s.publicHolidays || []).join('\n'))}</textarea></label>
  </div></div>
  ${s.locations.map((l, li) => `<div class="adm-card"><h2>${esc(l.name)} <small style="color:var(--ink);font-size:13px;font-weight:400">${esc(l.storeName)}</small></h2>
    <div class="adm-form-grid">
      <label class="adm-check full"><input type="checkbox" data-k="${li}.active" ${l.active !== false ? 'checked' : ''}> Location taking orders</label>
      <label class="full">New-order emails go to <span class="adm-help">comma separated</span><input data-listc="${li}.notifyEmails" value="${esc((l.notifyEmails || []).join(', '))}"></label>
      <label class="full">Store closures <span class="adm-help">YYYY-MM-DD, one per line</span><textarea rows="2" data-list="${li}.closedDates">${esc((l.closedDates || []).join('\n'))}</textarea></label>
    </div>
    <h3>Kitchen capacity <span class="adm-help">(shared by delivery and collection; portions = qty × pack size)</span></h3>
    <div class="adm-form-grid">
      <label>Max orders per time slot<input type="number" min="0" data-k="${li}.capacity.perSlotOrders" data-num value="${l.capacity?.perSlotOrders ?? ''}"></label>
      <label>Max portions per time slot<input type="number" min="0" data-k="${li}.capacity.perSlotUnits" data-num value="${l.capacity?.perSlotUnits ?? ''}"></label>
      <label>Max orders per day<input type="number" min="0" data-k="${li}.capacity.perDayOrders" data-num value="${l.capacity?.perDayOrders ?? ''}"></label>
      <label>Max portions per day<input type="number" min="0" data-k="${li}.capacity.perDayUnits" data-num value="${l.capacity?.perDayUnits ?? ''}"></label>
    </div>
    ${modeBlock(l, li, 'collection')}${modeBlock(l, li, 'delivery')}</div>`).join('')}
  <details class="adm-card"><summary><strong>Advanced: edit raw settings JSON</strong></summary>
    <p class="adm-help">For anything not in the form above (e.g. adding a new location). Click Apply, then Save settings.</p>
    <textarea id="s-json" rows="18" spellcheck="false" style="font-family:ui-monospace,Menlo,monospace;font-size:12px">${esc(JSON.stringify(s, null, 2))}</textarea>
    <p><button type="button" class="adm-btn" id="s-json-apply">Apply JSON</button></p></details>`;
}

function setPath(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  if (/^\d+$/.test(keys[0])) { o = obj.locations[+keys.shift()]; }
  while (keys.length > 1) { const k = keys.shift(); o = o[k] ??= {}; }
  o[keys[0]] = value;
}
$('#s-form').addEventListener('change', (e) => {
  const t = e.target;
  if (t.id === 's-json') return;
  const val = t.type === 'checkbox' ? t.checked : t.hasAttribute('data-money') ? (t.hasAttribute('data-nullable') && !t.value ? null : cents(t.value)) : t.hasAttribute('data-num') ? (t.value === '' ? null : Number(t.value)) : t.value;
  if (t.dataset.k) setPath(settings, t.dataset.k, val);
  if (t.dataset.list) setPath(settings, t.dataset.list, lines(t.value));
  if (t.dataset.listc) setPath(settings, t.dataset.listc, t.value.split(',').map((x) => x.trim()).filter(Boolean));
  if (t.dataset.hours) { const [li, m, d] = t.dataset.hours.split('.'); const c = settings.locations[li][m]; (c.hours ??= {})[d] = parseHours(t.value); }
  if (t.dataset.zone) {
    const [li, zi, k] = t.dataset.zone.split('.');
    const z = settings.locations[li].delivery.zones[zi];
    z[k] = k === 'postcodes' ? lines(t.value) : val;
  }
  markSettingsDirty();
});
$('#s-form').addEventListener('click', (e) => {
  const add = e.target.closest('[data-zone-add]');
  if (add) { const l = settings.locations[add.dataset.zoneAdd]; (l.delivery.zones ??= []).push({ id: 'zone-' + Date.now(), name: 'New zone', feeCents: 0, freeOverCents: null, minOrderCents: 0, postcodes: [] }); markSettingsDirty(); renderSettings(); }
  const del = e.target.closest('[data-zone-del]');
  if (del && confirm('Remove this delivery zone?')) { const [li, zi] = del.dataset.zoneDel.split('.'); settings.locations[li].delivery.zones.splice(zi, 1); markSettingsDirty(); renderSettings(); }
  if (e.target.id === 's-json-apply') {
    try { settings = JSON.parse($('#s-json').value); markSettingsDirty(); renderSettings(); toast('Applied. Review, then Save settings.'); } catch { toast('That JSON is not valid.'); }
  }
});
$('#s-save').addEventListener('click', async () => {
  try { settings = (await api('?action=settings', { method: 'POST', body: { settings } })).settings; settingsDirty = false; $('#s-dirty').hidden = true; renderSettings(); toast('Settings saved'); }
  catch (x) { toast(x.message); }
});

// ---------------------------------------------------------------- boot
(async () => {
  try { const { authed } = await api('?action=me'); authed ? start() : showLogin(); }
  catch { showLogin(); }
})();
