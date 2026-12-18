/**
 * A five-field cron (minute hour day-of-month month day-of-week), local time (spec 6). Day of
 * week 0 and 7 are Sunday. When both day fields are restricted, either may match (classic cron).
 */
interface Cron { min: Set<number>; hour: Set<number>; dom: Set<number>; mon: Set<number>; dow: Set<number>; domAny: boolean; dowAny: boolean; fixed: boolean }

function field(src: string, lo: number, hi: number): Set<number> | null {
  const out = new Set<number>();
  for (const part of src.split(',')) {
    const m = part.match(/^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/);
    if (!m) return null;
    const step = m[4] ? Number(m[4]) : 1;
    if (step < 1) return null;
    let a = lo;
    let b = hi;
    if (m[1] !== '*') { a = Number(m[2]); b = m[3] !== undefined ? Number(m[3]) : (m[4] ? hi : a); }
    if (a < lo || b > hi || a > b) return null;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out.size ? out : null;
}

export function parseCron(expr: string): Cron | null {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return null;
  const [min, hour, dom, mon, dow] = [field(f[0]!, 0, 59), field(f[1]!, 0, 23), field(f[2]!, 1, 31), field(f[3]!, 1, 12), field(f[4]!, 0, 7)];
  if (!min || !hour || !dom || !mon || !dow) return null;
  if (dow.has(7)) dow.add(0);
  // «Fixed» jobs (minute and hour given): run once across daylight-saving changes, like classic cron.
  return { min, hour, dom, mon, dow, domAny: f[2] === '*', dowAny: f[4] === '*', fixed: !f[0]!.includes('*') && !f[1]!.includes('*') };
}

interface Wall { min: number; hour: number; day: number; mon: number; dow: number }
const local = (d: Date): Wall => ({ min: d.getMinutes(), hour: d.getHours(), day: d.getDate(), mon: d.getMonth() + 1, dow: d.getDay() });
const utc = (d: Date): Wall => ({ min: d.getUTCMinutes(), hour: d.getUTCHours(), day: d.getUTCDate(), mon: d.getUTCMonth() + 1, dow: d.getUTCDay() });

function dayOk(c: Cron, w: Wall): boolean {
  const domOk = c.dom.has(w.day);
  const dowOk = c.dow.has(w.dow);
  if (c.domAny && c.dowAny) return true;
  if (c.domAny) return dowOk;
  if (c.dowAny) return domOk;
  return domOk || dowOk;
}
const matches = (c: Cron, w: Wall) => c.min.has(w.min) && c.hour.has(w.hour) && c.mon.has(w.mon) && dayOk(c, w);

/**
 * The first run strictly after `after` (ms), within ~4 years, or null. Time advances in real
 * minutes, matched against the local clock: a fixed job whose time falls in
 * the hour skipped in spring runs right after the jump; in autumn it runs once, not twice.
 */
export function nextRun(expr: string, after: number): number | null {
  const c = parseCron(expr);
  if (!c) return null;
  let t = Math.floor(after / 60_000) * 60_000 + 60_000;
  const limit = after + 4 * 366 * 864e5;
  let prevOffset = new Date(t - 60_000).getTimezoneOffset();
  while (t <= limit) {
    const d = new Date(t);
    const w = local(d);
    const offset = d.getTimezoneOffset();
    if (c.fixed && offset < prevOffset) {
      // Spring forward: the wall times that did not exist, just before this one.
      const wallNow = Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes());
      for (let k = prevOffset - offset; k >= 1; k--) if (matches(c, utc(new Date(wallNow - k * 60_000)))) return t;
    }
    prevOffset = offset;
    if (!c.mon.has(w.mon)) { t = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime(); continue; }
    if (!dayOk(c, w)) { t = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime(); continue; }
    if (!c.hour.has(w.hour)) { t += (60 - w.min) * 60_000; continue; }
    if (c.min.has(w.min)) {
      const before = local(new Date(t - 3_600_000));
      const repeated = before.hour === w.hour && before.min === w.min && before.day === w.day;
      if (!(c.fixed && repeated)) return t;
    }
    t += 60_000;
  }
  return null;
}

/**
 * How many runs fall in (after, before), both inside one local day, and the last of them: worked out
 * from the cron's hours and minutes, never by stepping through them (the calendar's
 * month of an every-minute routine). Null on a day the clocks change (its runs are not plain hour ×
 * minute there: the caller lists them with nextRun) or when `before` is past that day's end.
 */
export function countBetween(expr: string, after: number, before: number): { count: number; last: number | null } | null {
  const c = parseCron(expr);
  if (!c) return null;
  const d = new Date(after);
  const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayEnd = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1).getTime();
  if (before > dayEnd || dayEnd - dayStart !== 864e5) return null;
  if (new Date(dayStart).getTimezoneOffset() !== new Date(dayEnd - 1).getTimezoneOffset()) return null;
  const w = local(new Date(dayStart));
  if (!c.mon.has(w.mon) || !dayOk(c, w)) return { count: 0, last: null };
  let count = 0;
  let last: number | null = null;
  for (const h of c.hour) {
    for (const m of c.min) {
      const at = dayStart + h * 3_600_000 + m * 60_000;
      if (at <= after || at >= before) continue;
      count += 1;
      if (last === null || at > last) last = at;
    }
  }
  return { count, last };
}

/** Every run in (from, to]. */
export function dueBetween(expr: string, from: number, to: number): number[] {
  const out: number[] = [];
  let t = nextRun(expr, from);
  while (t !== null && t <= to && out.length < 10_000) { out.push(t); t = nextRun(expr, t); }
  return out;
}

/**
 * The last run in (from, to], or null: what the clock judges a window by (on time or late). Found
 * by halving with `nextRun` (about twenty calls for a week of an every-minute cron), never by
 * listing every run in it: a window can be days long (asleep, or under the plan limit).
 */
export function lastDue(expr: string, from: number, to: number): number | null {
  const first = nextRun(expr, from);
  if (first === null || first > to) return null;
  // The first run at or after the whole minute s: it only grows with s, so the runs up to `to` are
  // those of s in [first, L], L being the last one.
  const at = (s: number) => nextRun(expr, s - 1);
  let good = first;
  let bad = Math.floor(to / 60_000) * 60_000 + 60_000;
  while (bad - good > 60_000) {
    const mid = good + Math.floor((bad - good) / 120_000) * 60_000;
    const r = at(mid);
    if (r !== null && r <= to) good = mid; else bad = mid;
  }
  return at(good);
}
