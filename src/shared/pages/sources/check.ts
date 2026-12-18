import { Checker, isObj, join, knownTimeZone, type Obj } from '../check.ts';
import { looksLikeKeyName, looksLikeKeyUrl } from '../../key-args.ts';
import { badPlaceholders, fillDates } from './dates.ts';
import { safeRemoteAddress } from '../../address.ts';
import type { PageData } from '../types.ts';
import { MAX_AGE, MAX_PAGES, SECRET_REF, SOURCE_FIELDS, SOURCE_KINDS, VAT, sourceData, type SourceKind } from './declare.ts';

/**
 * The checks of a recipe's `sources`: each one's id, kind and fields, its date column, its zone and
 * its units against the rows Battuta read for it. Every problem is a warning at its place.
 */

export const MAX_SOURCES = 8;
const ID = /^[A-Za-z0-9_-]{1,40}$/;
const ROW_PARSE = ['iso', 'yyyymmdd', 'yyyymm', 'unix', 'unix_ms', 'dmy', 'comma'] as const;

/** A column of a source's rows, of the type asked for when one is: what each check of a column uses. */
export function checkColumn(c: Checker, data: PageData, source: string, v: unknown, at: string, type?: 'number' | 'date', block?: string): boolean {
  if (typeof v !== 'string' || !v) { c.warn(at, 'bad-type', { field: at.split('.').pop() ?? '', expected: 'text' }, block); return false; }
  const rows = sourceData(data, source);
  if (!rows) return false;
  const has = rows.columns.find((x) => x.name === v)?.type;
  const named: Record<string, string> = source === 'sheet' ? {} : { source };
  if (!has) { c.warn(at, 'unknown-column', { column: v, columns: rows.columns.map((x) => x.name).join(', '), ...named }, block); return false; }
  if (type === 'number' && has !== 'number') { c.warn(at, 'not-number-column', { column: v }, block); return false; }
  if (type === 'date' && has !== 'date') { c.warn(at, 'not-date-column', { column: v }, block); return false; }
  return true;
}

/**
 * A connector's call: its connector, its tool and its arguments. A key never goes in a recipe (it
 * travels with the page and its versions): an argument named as one is refused; the connector keeps
 * its own keys. Its dates are only the known ones.
 */
function checkCall(c: Checker, v: unknown, at: string): void {
  if (!c.shape(v, at, ['connector', 'tool', 'arguments'], ['connector', 'tool'])) return;
  c.text(v, 'connector', at);
  c.text(v, 'tool', at);
  if (v.arguments === undefined) return;
  if (!isObj(v.arguments)) { c.warn(`${at}.arguments`, 'bad-type', { field: 'arguments', expected: 'object' }); return; }
  walkValues(c, v.arguments, `${at}.arguments`);
}

/** Keys named as keys, and dates of the known ones, anywhere in a call's arguments or a request's body. */
function walkValues(c: Checker, v: unknown, where: string, depth = 0): void {
  if (depth > 8) return;
  if (typeof v === 'string') {
    if (new RegExp(SECRET_REF.source).test(v)) { c.warn(where, 'secret-outside-header'); return; }
    const bad = badPlaceholders(v);
    if (bad.length) c.warn(where, 'bad-placeholder', { value: bad[0]! });
    return;
  }
  if (Array.isArray(v)) { v.forEach((y, i) => walkValues(c, y, `${where}[${i}]`, depth + 1)); return; }
  if (!isObj(v)) return;
  for (const [k, y] of Object.entries(v)) {
    if (looksLikeKeyName(k)) c.warn(`${where}.${k}`, 'key-argument', { name: k });
    else walkValues(c, y, `${where}.${k}`, depth + 1);
  }
}

/** Headers whose value is a key: only named, `{{secret:<name>}}`, never written. */
const KEY_HEADER = /^(authorization|proxy-authorization|cookie)$/i;

/**
 * A web address's request: https (http only on this computer), no name or password in it, and its
 * keys named in headers only (`{{secret:<name>}}`), which never go in its address or its body.
 * Whether its host is a private network is Battuta's to check when it asks, with the person's setting.
 */
function checkRequest(c: Checker, v: unknown, at: string): void {
  if (!c.shape(v, at, ['method', 'url', 'headers', 'body'], ['url'])) return;
  c.oneOf(v, 'method', ['GET', 'POST'], at);
  if (c.text(v, 'url', at) && typeof v.url === 'string') {
    if (new RegExp(SECRET_REF.source).test(v.url)) c.warn(`${at}.url`, 'secret-outside-header');
    else if (looksLikeKeyUrl(v.url)) c.warn(`${at}.url`, 'secret-outside-header');
    else {
      const bad = badPlaceholders(v.url);
      if (bad.length) c.warn(`${at}.url`, 'bad-placeholder', { value: bad[0]! });
      else {
        try { safeRemoteAddress(String(fillDates(v.url, 0)), { allowPrivate: true }); } catch { c.warn(`${at}.url`, 'bad-url', { value: v.url.slice(0, 200) }); }
      }
    }
  }
  if (v.headers !== undefined) {
    if (!isObj(v.headers)) c.warn(`${at}.headers`, 'bad-type', { field: 'headers', expected: 'object' });
    else {
      for (const [k, h] of Object.entries(v.headers)) {
        const hat = `${at}.headers.${k}`;
        if (typeof h !== 'string') { c.warn(hat, 'bad-type', { field: k, expected: 'text' }); continue; }
        const named = new RegExp(SECRET_REF.source).test(h);
        if (!named && (KEY_HEADER.test(k) || looksLikeKeyName(k))) { c.warn(hat, 'key-argument', { name: k }); continue; }
        const bad = badPlaceholders(h.replace(new RegExp(SECRET_REF.source, 'g'), ''));
        if (bad.length) c.warn(hat, 'bad-placeholder', { value: bad[0]! });
      }
    }
  }
  if (v.body !== undefined) walkValues(c, v.body, `${at}.body`);
}

/** A variable's name a program may get. */
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const ONLY_SECRET = new RegExp(`^\\s*${SECRET_REF.source}\\s*$`);

/**
 * A program's command (a list, never a shell's line) and its variables: a key only in `env`, named as
 * `{{secret:<name>}}`, never written in its command (`--token=…`) nor named there; dates only the known ones.
 */
function checkRun(c: Checker, v: unknown, at: string): void {
  if (!c.shape(v, at, ['command', 'env'], ['command'])) return;
  if (!Array.isArray(v.command) || !v.command.length || v.command.length > 50 || v.command.some((x) => typeof x !== 'string' || !x || x.length > 2000)) {
    c.warn(`${at}.command`, 'bad-type', { field: 'command', expected: 'list of text' });
  } else {
    const args = v.command as string[];
    args.forEach((a, i) => {
      const aat = `${at}.command[${i}]`;
      if (new RegExp(SECRET_REF.source).test(a) || looksLikeKeyUrl(a)) { c.warn(aat, 'secret-outside-header'); return; }
      const flag = /^--?([A-Za-z][A-Za-z0-9_-]*)(=.*)?$/.exec(a);
      if (flag && looksLikeKeyName(flag[1]!) && (flag[2] || i + 1 < args.length)) { c.warn(aat, 'key-argument', { name: flag[1]! }); return; }
      const bad = badPlaceholders(a);
      if (bad.length) c.warn(aat, 'bad-placeholder', { value: bad[0]! });
    });
  }
  if (v.env === undefined) return;
  if (!isObj(v.env)) { c.warn(`${at}.env`, 'bad-type', { field: 'env', expected: 'object' }); return; }
  for (const [k, x] of Object.entries(v.env)) {
    const eat = `${at}.env.${k}`;
    if (!ENV_NAME.test(k)) c.warn(eat, 'bad-value', { field: 'env', value: k, allowed: 'letters, digits and _' });
    else if (typeof x !== 'string' || !ONLY_SECRET.test(x)) c.warn(eat, 'script-env', { name: k });
  }
}

function checkPages(c: Checker, v: unknown, at: string): void {
  if (!c.shape(v, at, ['param', 'start', 'next', 'max'], [])) return;
  c.text(v, 'param', at);
  c.text(v, 'next', at);
  if (v.param === undefined && v.next === undefined) c.warn(`${at}.param`, 'missing-field', { field: 'param' });
  for (const k of ['start', 'max'] as const) {
    if (v[k] !== undefined && (typeof v[k] !== 'number' || !Number.isInteger(v[k]) || (v[k] as number) < 0)) c.warn(`${at}.${k}`, 'bad-type', { field: k, expected: 'number' });
  }
  if (typeof v.max === 'number' && v.max > MAX_PAGES) c.warn(`${at}.max`, 'bad-value', { field: 'max', value: String(v.max), allowed: `1–${MAX_PAGES}` });
}

function checkRows(c: Checker, v: unknown, at: string): void {
  if (!c.shape(v, at, ['format', 'at', 'columns'], [])) return;
  c.oneOf(v, 'format', ['json', 'csv', 'tsv'], at);
  c.text(v, 'at', at);
  if (!c.list(v, 'columns', at)) return;
  (v.columns as unknown[]).forEach((col, i) => {
    const cat = `${at}.columns[${i}]`;
    if (!c.shape(col, cat, ['name', 'at', 'type', 'parse'], ['name'])) return;
    c.text(col, 'name', cat);
    c.text(col, 'at', cat);
    c.oneOf(col, 'type', ['text', 'number', 'date'], cat);
    c.oneOf(col, 'parse', ROW_PARSE, cat);
  });
}

function checkUnits(c: Checker, data: PageData, id: string, units: unknown, at: string): void {
  if (!isObj(units)) { c.warn(at, 'not-object'); return; }
  for (const [col, u] of Object.entries(units)) {
    const uat = `${at}.${col}`;
    checkColumn(c, data, id, col, uat, 'number');
    if (!c.shape(u, uat, ['unit', 'vat', 'vat_rate'], ['unit'])) continue;
    if (u.unit !== undefined && (typeof u.unit !== 'string' || !/^[A-Z]{3}$/.test(u.unit))) c.warn(`${uat}.unit`, 'bad-value', { field: 'unit', value: String(u.unit), allowed: 'EUR, USD, GBP…' });
    c.oneOf(u, 'vat', VAT, uat);
    if (u.vat_rate !== undefined && (typeof u.vat_rate !== 'number' || !(u.vat_rate > 0 && u.vat_rate < 1))) {
      c.warn(`${uat}.vat_rate`, 'bad-value', { field: 'vat_rate', value: String(u.vat_rate), allowed: '0.21, 0.10, 0.04…' });
    }
  }
}

/** The `sources` of a recipe, each one against its rows. */
export function checkSources(c: Checker, r: Obj, data: PageData, at: string): void {
  if (r.source !== undefined) c.warn(join(at, 'source'), 'two-sources');
  if (!c.list(r, 'sources', at)) return;
  const list = r.sources as unknown[];
  if (!list.length || list.length > MAX_SOURCES) c.warn(join(at, 'sources'), 'bad-value', { field: 'sources', value: String(list.length), allowed: `1–${MAX_SOURCES}` });
  const ids = new Set<string>();
  list.forEach((s, i) => {
    const sat = `${join(at, 'sources')}[${i}]`;
    if (!isObj(s)) { c.warn(sat, 'not-object'); return; }
    const kind = (SOURCE_KINDS as readonly unknown[]).includes(s.kind) ? s.kind as SourceKind : null;
    if (!c.shape(s, sat, kind ? SOURCE_FIELDS[kind] : Object.keys(s), ['id', 'kind'])) return;
    if (!kind) { if (s.kind !== undefined) c.warn(`${sat}.kind`, 'bad-value', { field: 'kind', value: String(s.kind), allowed: SOURCE_KINDS.join(', ') }); }
    if (s.id !== undefined) {
      if (typeof s.id !== 'string' || !ID.test(s.id)) c.warn(`${sat}.id`, 'bad-value', { field: 'id', value: String(s.id), allowed: 'letters, digits, - and _' });
      else if (ids.has(s.id)) c.warn(`${sat}.id`, 'duplicate-source', { value: s.id });
      else ids.add(s.id);
    }
    for (const k of ['label', 'system', 'says', 'sheet']) c.text(s, k, sat);
    if (s.time_zone !== undefined && (typeof s.time_zone !== 'string' || !knownTimeZone(s.time_zone))) c.warn(`${sat}.time_zone`, 'bad-time-zone', { value: String(s.time_zone) });
    if (s.rows !== undefined) checkRows(c, s.rows, `${sat}.rows`);
    if (kind === 'file' && s.file === undefined) c.warn(`${sat}.file`, 'missing-field', { field: 'file' });
    else if (kind === 'file') c.text(s, 'file', sat);
    if (kind === 'connector' && s.call === undefined) c.warn(`${sat}.call`, 'missing-field', { field: 'call' });
    else if (kind === 'connector') checkCall(c, s.call, `${sat}.call`);
    if (kind === 'http' && s.request === undefined) c.warn(`${sat}.request`, 'missing-field', { field: 'request' });
    else if (kind === 'http') checkRequest(c, s.request, `${sat}.request`);
    if (kind === 'script' && s.run === undefined) c.warn(`${sat}.run`, 'missing-field', { field: 'run' });
    else if (kind === 'script') checkRun(c, s.run, `${sat}.run`);
    if (s.pages !== undefined) checkPages(c, s.pages, `${sat}.pages`);
    if (s.max_age !== undefined) {
      if (typeof s.max_age !== 'number' || !Number.isFinite(s.max_age)) c.warn(`${sat}.max_age`, 'bad-type', { field: 'max_age', expected: 'number' });
      else if (s.max_age < MAX_AGE.floor || s.max_age > MAX_AGE.ceiling) c.warn(`${sat}.max_age`, 'bad-value', { field: 'max_age', value: String(s.max_age), allowed: `${MAX_AGE.floor}–${MAX_AGE.ceiling} minutes` });
    }
    if (!kind || typeof s.id !== 'string') return;
    if (!sourceData(data, s.id)) { c.warn(sat, 'no-data'); return; }
    if (s.date !== undefined) checkColumn(c, data, s.id, s.date, `${sat}.date`, 'date');
    if (s.units !== undefined) checkUnits(c, data, s.id, s.units, `${sat}.units`);
  });
}
