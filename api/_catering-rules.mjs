// Business rules: pricing, cart validation, delivery zones and slot availability.
// Pure functions — the database is passed in as data (existing slot usage), so
// the same code runs server-side for validation and in tests.

import { nzToUtc, todayNZ, addDays, weekdayOf, toMinutes, fromMinutes, isValidDateStr } from './_catering-time.mjs';

export class RuleError extends Error {
  constructor(code, message, field) { super(message); this.code = code; this.field = field; }
}

export const COUNTED_STATUSES = ['pending_payment', 'paid', 'confirmed', 'preparing', 'ready', 'delivered', 'completed'];

export function getLocation(settings, id) {
  return settings.locations.find((l) => l.id === id && l.active !== false) || null;
}

export function gstOf(totalCents, settings) {
  const r = settings.gstRate ?? 0.15;
  return settings.pricesIncludeGst === false ? Math.round(totalCents * r) : Math.round((totalCents * r) / (1 + r));
}

// ---------------------------------------------------------------- pricing

/**
 * Validate & price a cart against the live menu. Never trusts client prices.
 * cart: [{ productId, qty, options: { [groupId]: [optionId] }, note }]
 * Returns { lines, errors, subtotalCents, units }.
 */
export function priceCart(cart, menu, locationId) {
  const errors = [];
  const lines = [];
  if (!Array.isArray(cart) || cart.length === 0) {
    return { lines, errors: [{ code: 'empty', message: 'Your basket is empty.' }], subtotalCents: 0, units: 0 };
  }
  if (cart.length > 60) errors.push({ code: 'too_many_lines', message: 'Too many basket lines.' });
  const cats = new Map(menu.categories.map((c) => [c.id, c]));

  cart.slice(0, 60).forEach((item, index) => {
    const product = menu.products.find((x) => x.id === item?.productId);
    const err = (code, message) => errors.push({ index, productId: item?.productId, code, message });
    if (!product) return err('not_found', 'This item is no longer on the menu.');
    const cat = cats.get(product.categoryId);
    if (!product.available || (cat && cat.active === false)) return err('unavailable', `${product.name} is currently unavailable.`);
    if (locationId && Array.isArray(product.locations) && !product.locations.includes(locationId)) {
      return err('not_at_location', `${product.name} isn't available from this location.`);
    }
    const qty = Number(item.qty);
    const min = product.minQty || 1, step = product.qtyStep || 1, max = product.maxQty || 1000;
    if (!Number.isInteger(qty) || qty < 1) return err('bad_qty', `Invalid quantity for ${product.name}.`);
    if (qty < min) err('below_min_qty', `${product.name} has a minimum of ${min}.`);
    if (qty > max) err('above_max_qty', `${product.name} has a maximum of ${max} per order.`);
    if ((qty - min) % step !== 0 && qty >= min) err('bad_step', `${product.name} is sold in multiples of ${step}.`);

    let unit = product.priceCents;
    const chosen = [];
    const opts = item.options && typeof item.options === 'object' ? item.options : {};
    for (const g of product.optionGroups || []) {
      const ids = Array.isArray(opts[g.id]) ? [...new Set(opts[g.id].map(String))] : [];
      const minSel = g.required ? Math.max(1, g.min || 1) : g.min || 0;
      const maxSel = g.type === 'single' ? 1 : g.max || g.options.length;
      if (ids.length < minSel) err('option_required', `Choose ${g.name.toLowerCase()} for ${product.name}.`);
      if (ids.length > maxSel) err('too_many_options', `Too many ${g.name.toLowerCase()} choices for ${product.name}.`);
      for (const id of ids) {
        const o = g.options.find((x) => x.id === id);
        if (!o || o.available === false) { err('bad_option', `An option for ${product.name} is no longer available.`); continue; }
        unit += o.priceDeltaCents || 0;
        chosen.push({ groupId: g.id, groupName: g.name, optionId: o.id, name: o.name, priceDeltaCents: o.priceDeltaCents || 0 });
      }
    }
    for (const gid of Object.keys(opts)) {
      if (!(product.optionGroups || []).some((g) => g.id === gid)) err('bad_option', `An option for ${product.name} is no longer available.`);
    }
    const note = typeof item.note === 'string' ? item.note.slice(0, 300) : '';
    lines.push({
      index, productId: product.id, name: product.name, categoryId: product.categoryId,
      qty, unitCents: unit, lineCents: unit * qty, options: chosen, note,
      packSize: product.packSize || 1, units: qty * (product.packSize || 1), unitLabel: product.unitLabel || '',
    });
  });

  const subtotalCents = lines.reduce((s, l) => s + l.lineCents, 0);
  const units = lines.reduce((s, l) => s + l.units, 0);
  return { lines, errors, subtotalCents, units };
}

// ---------------------------------------------------------------- delivery

export function normaliseAddress(a = {}) {
  const s = (v, n = 120) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
  return { line1: s(a.line1), line2: s(a.line2), suburb: s(a.suburb, 80), city: s(a.city, 80), postcode: s(a.postcode, 4) };
}

export function findZone(location, postcode) {
  if (!location?.delivery?.enabled) return null;
  return (location.delivery.zones || []).find((z) => (z.postcodes || []).includes(postcode)) || null;
}

export function validateAddress(location, address) {
  const a = normaliseAddress(address);
  if (!a.line1) throw new RuleError('address_required', 'Enter a street address.', 'line1');
  if (!a.city) throw new RuleError('address_required', 'Enter a city.', 'city');
  if (!/^\d{4}$/.test(a.postcode)) throw new RuleError('bad_postcode', 'Enter a 4-digit NZ postcode.', 'postcode');
  const zone = findZone(location, a.postcode);
  if (!zone) throw new RuleError('outside_zone', `Sorry, we don't deliver to ${a.postcode} from ${location.name} yet. Try collection, or send us an enquiry below.`, 'postcode');
  return { address: a, zone };
}

export function deliveryFee(zone, subtotalCents) {
  if (!zone) return 0;
  if (zone.freeOverCents && subtotalCents >= zone.freeOverCents) return 0;
  return zone.feeCents || 0;
}

export function minimumFor(location, mode, zone) {
  if (mode === 'delivery') return Math.max(location.delivery?.minOrderCents || 0, zone?.minOrderCents || 0);
  return location.collection?.minOrderCents || 0;
}

// ---------------------------------------------------------------- scheduling

function isClosedDate(settings, location, date) {
  return (settings.publicHolidays || []).includes(date) || (location.closedDates || []).includes(date);
}

/** All configured slot windows for a date (ignoring time/capacity). */
export function slotTemplate(mode, location, date, settings) {
  const cfg = location[mode];
  if (!cfg?.enabled || isClosedDate(settings, location, date)) return [];
  const windows = cfg.hours?.[weekdayOf(date)] || [];
  const step = cfg.slotMinutes || 30;
  const out = [];
  for (const [start, end] of windows) {
    for (let m = toMinutes(start); m + step <= toMinutes(end); m += step) {
      out.push({ start: fromMinutes(m), end: fromMinutes(m + step) });
    }
  }
  return out;
}

/** Is it still possible (time-wise) to book this slot right now? */
export function slotOpen(mode, location, date, start, now = new Date()) {
  const cfg = location[mode];
  const startUtc = nzToUtc(date, start);
  if (cfg.cutoff) {
    const cutoffUtc = nzToUtc(addDays(date, -(cfg.cutoff.daysBefore || 0)), cfg.cutoff.time || '23:59');
    if (now.getTime() >= cutoffUtc.getTime()) return { open: false, reason: 'cutoff' };
  }
  if (startUtc.getTime() < now.getTime() + (cfg.leadTimeHours || 0) * 3600e3) return { open: false, reason: 'lead_time' };
  return { open: true, startUtc };
}

/**
 * usage: { slots: {'YYYY-MM-DD|HH:MM': {orders, units}}, days: {'YYYY-MM-DD': {orders, units}} }
 * extraUnits: units in the order being placed (so capacity is checked for it).
 */
export function slotsForDate({ settings, location, mode, date, usage, now = new Date(), extraUnits = 0 }) {
  const cap = location.capacity || {};
  const day = usage?.days?.[date] || { orders: 0, units: 0 };
  const dayFull = (cap.perDayOrders && day.orders + 1 > cap.perDayOrders) || (cap.perDayUnits && day.units + extraUnits > cap.perDayUnits);
  return slotTemplate(mode, location, date, settings).map((s) => {
    const u = usage?.slots?.[`${date}|${s.start}`] || { orders: 0, units: 0 };
    const t = slotOpen(mode, location, date, s.start, now);
    let available = t.open, reason = t.open ? null : t.reason;
    if (available && (dayFull ||
      (cap.perSlotOrders && u.orders + 1 > cap.perSlotOrders) ||
      (cap.perSlotUnits && u.units + extraUnits > cap.perSlotUnits))) { available = false; reason = 'full'; }
    return { ...s, available, reason };
  });
}

/** Availability for a run of dates (used by the date picker). */
export function availability({ settings, location, mode, usage, now = new Date(), days, extraUnits = 0 }) {
  const out = [];
  const start = todayNZ(now);
  const n = Math.min(days || settings.maxDaysAhead || 60, settings.maxDaysAhead || 60);
  for (let i = 0; i <= n; i++) {
    const date = addDays(start, i);
    const slots = slotsForDate({ settings, location, mode, date, usage, now, extraUnits });
    out.push({ date, slots, available: slots.some((s) => s.available) });
  }
  return out;
}

/** Full server-side validation of fulfilment details. Throws RuleError. */
export function validateFulfilment({ settings, fulfilment, usage, units, now = new Date() }) {
  if (settings.orderingEnabled === false) throw new RuleError('ordering_paused', 'Online catering orders are paused right now. Send us an enquiry below.');
  const location = getLocation(settings, fulfilment?.locationId);
  if (!location) throw new RuleError('bad_location', 'Choose Auckland or Hamilton.', 'locationId');
  const mode = fulfilment.mode;
  if (mode !== 'delivery' && mode !== 'collection') throw new RuleError('bad_mode', 'Choose delivery or collection.', 'mode');
  if (!location[mode]?.enabled) throw new RuleError('mode_unavailable', `${mode === 'delivery' ? 'Delivery' : 'Collection'} isn't available from ${location.name}.`, 'mode');

  let zone = null, address = null;
  if (mode === 'delivery') ({ address, zone } = validateAddress(location, fulfilment.address));

  const date = fulfilment.date;
  if (!isValidDateStr(date)) throw new RuleError('date_required', 'Choose a date.', 'date');
  const maxDate = addDays(todayNZ(now), settings.maxDaysAhead || 60);
  if (date > maxDate) throw new RuleError('too_far', 'That date is too far ahead to book online.', 'date');
  const slots = slotsForDate({ settings, location, mode, date, usage, now, extraUnits: units || 0 });
  const slot = slots.find((s) => s.start === fulfilment.slot);
  if (!slot) throw new RuleError('slot_required', 'Choose a time.', 'slot');
  if (!slot.available) {
    const msg = { lead_time: 'That time needs more notice. Please choose a later time.', cutoff: 'Orders for that day have closed. Please choose another day.', full: 'That time is fully booked. Please choose another time.' }[slot.reason];
    throw new RuleError('slot_unavailable', msg || 'That time is no longer available.', 'slot');
  }
  return { location, mode, zone, address, date, slot, slotStartUtc: nzToUtc(date, slot.start) };
}

/** Totals given a priced cart and validated fulfilment. */
export function totals(settings, priced, location, mode, zone) {
  const subtotalCents = priced.subtotalCents;
  const deliveryCents = mode === 'delivery' ? deliveryFee(zone, subtotalCents) : 0;
  const totalCents = subtotalCents + deliveryCents;
  const minimumCents = location ? minimumFor(location, mode, zone) : 0;
  return {
    subtotalCents, deliveryCents, totalCents, gstCents: gstOf(totalCents, settings),
    minimumCents, belowMinimum: subtotalCents < minimumCents,
    freeDeliveryOverCents: mode === 'delivery' ? zone?.freeOverCents || null : null,
  };
}

/** Settings safe to send to the browser (strips notify emails). */
export function publicSettings(settings) {
  return {
    currency: settings.currency, gstRate: settings.gstRate, pricesIncludeGst: settings.pricesIncludeGst,
    showPlaceholderBanner: !!settings.showPlaceholderBanner, orderingEnabled: settings.orderingEnabled !== false,
    maxDaysAhead: settings.maxDaysAhead,
    locations: settings.locations.filter((l) => l.active !== false).map((l) => ({
      id: l.id, name: l.name, storeName: l.storeName, address: l.address,
      collection: l.collection?.enabled ? { enabled: true, pickupPoint: l.collection.pickupPoint, minOrderCents: l.collection.minOrderCents, leadTimeHours: l.collection.leadTimeHours, cutoff: l.collection.cutoff } : { enabled: false },
      delivery: l.delivery?.enabled ? {
        enabled: true, minOrderCents: l.delivery.minOrderCents, leadTimeHours: l.delivery.leadTimeHours, cutoff: l.delivery.cutoff,
        zones: (l.delivery.zones || []).map((z) => ({ id: z.id, name: z.name, feeCents: z.feeCents, freeOverCents: z.freeOverCents, minOrderCents: z.minOrderCents, postcodes: z.postcodes })),
      } : { enabled: false },
    })),
  };
}

/** Basic sanity checks before admin-saved settings are accepted. */
export function validateSettingsDoc(s) {
  const problems = [];
  if (!s || typeof s !== 'object') return ['Settings must be an object.'];
  if (!Array.isArray(s.locations) || !s.locations.length) problems.push('At least one location is required.');
  const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
  for (const l of s.locations || []) {
    if (!l.id || !l.name) problems.push('Each location needs an id and name.');
    for (const mode of ['collection', 'delivery']) {
      const c = l[mode]; if (!c) continue;
      for (const [day, wins] of Object.entries(c.hours || {})) {
        if (!['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].includes(day)) problems.push(`${l.name} ${mode}: unknown day "${day}".`);
        for (const w of wins || []) if (!Array.isArray(w) || !timeRe.test(w[0]) || !timeRe.test(w[1]) || w[0] >= w[1]) problems.push(`${l.name} ${mode} ${day}: hours must be ["HH:MM","HH:MM"].`);
      }
      if (c.cutoff && !timeRe.test(c.cutoff.time || '')) problems.push(`${l.name} ${mode}: cutoff time must be HH:MM.`);
      if (!(c.slotMinutes > 0)) problems.push(`${l.name} ${mode}: slotMinutes must be > 0.`);
    }
    for (const z of l.delivery?.zones || []) for (const pc of z.postcodes || []) if (!/^\d{4}$/.test(pc)) problems.push(`${l.name} zone ${z.name}: bad postcode "${pc}".`);
    for (const d of l.closedDates || []) if (!isValidDateStr(d)) problems.push(`${l.name}: bad closed date "${d}".`);
  }
  for (const d of s.publicHolidays || []) if (!isValidDateStr(d)) problems.push(`Bad public holiday "${d}".`);
  return problems;
}

export function validateMenuDoc(m) {
  const problems = [];
  if (!m || !Array.isArray(m.categories) || !Array.isArray(m.products)) return ['Menu needs categories and products.'];
  const catIds = new Set(m.categories.map((c) => c.id));
  const ids = new Set();
  for (const p of m.products) {
    if (!p.id || !/^[a-z0-9-]+$/.test(p.id)) problems.push(`Product "${p.name}" needs a lowercase id (letters, numbers, dashes).`);
    if (ids.has(p.id)) problems.push(`Duplicate product id ${p.id}.`); ids.add(p.id);
    if (!catIds.has(p.categoryId)) problems.push(`${p.name}: unknown category.`);
    if (!Number.isInteger(p.priceCents) || p.priceCents < 0) problems.push(`${p.name}: price must be whole cents.`);
    if (!p.name) problems.push('Every product needs a name.');
  }
  return problems;
}
