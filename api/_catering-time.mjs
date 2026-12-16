// New Zealand local-time helpers. Every scheduling rule is expressed in
// Pacific/Auckland wall-clock time; these helpers convert to/from UTC with
// correct daylight-saving handling (NZDT starts last Sunday of September,
// ends first Sunday of April). No hardcoded offsets.

export const TZ = 'Pacific/Auckland';

const fmt = new Intl.DateTimeFormat('en-NZ', {
  timeZone: TZ,
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
  hourCycle: 'h23', weekday: 'short',
});

/** Wall-clock parts of a UTC instant in NZ. */
export function nzParts(date = new Date()) {
  const p = {};
  for (const { type, value } of fmt.formatToParts(date)) p[type] = value;
  return {
    year: +p.year, month: +p.month, day: +p.day,
    hour: +p.hour, minute: +p.minute, second: +p.second,
    weekday: p.weekday.toLowerCase().slice(0, 3), // mon..sun
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}`,
  };
}

/** Offset (ms) of NZ from UTC at a given instant. */
function offsetAt(ms) {
  const p = nzParts(new Date(ms));
  const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return asUtc - Math.floor(ms / 1000) * 1000;
}

/** Convert NZ wall-clock 'YYYY-MM-DD' + 'HH:MM' into a UTC Date. */
export function nzToUtc(dateStr, timeStr = '00:00') {
  const [y, m, d] = dateStr.split('-').map(Number);
  const [hh, mm] = timeStr.split(':').map(Number);
  const wall = Date.UTC(y, m - 1, d, hh, mm);
  let guess = wall - offsetAt(wall);
  guess = wall - offsetAt(guess); // second pass settles DST edges
  return new Date(guess);
}

export function todayNZ(now = new Date()) { return nzParts(now).date; }

/** Add whole days to a 'YYYY-MM-DD' calendar date (timezone-free). */
export function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return t.toISOString().slice(0, 10);
}

export function weekdayOf(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

export function toMinutes(hhmm) { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; }
export function fromMinutes(min) {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

export function isValidDateStr(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  return addDays(s, 0) === s;
}
