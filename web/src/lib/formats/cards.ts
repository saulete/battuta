/**
 * Calendar events (.ics, RFC 5545) and contacts (.vcf, vCard 2.1 to 4.0) as cards (spec 6).
 * Only what a person reads; recurrence is shown as the rule says, never expanded.
 */
interface Prop { name: string; params: Record<string, string>; value: string }

export interface When { date: Date; allDay: boolean; /** Wall time of a named zone, shown with its name. */ zone: string | null; utc: boolean }
export interface CalendarEvent {
  summary: string; start: When | null; end: When | null; location: string; description: string;
  organizer: string; attendees: string[]; repeat: { freq: string; interval: number; count: number | null; until: When | null } | null;
  url: string; status: string;
}
export interface Contact {
  name: string; org: string; title: string; note: string; birthday: string;
  phones: { type: string; value: string }[]; emails: { type: string; value: string }[];
  addresses: { type: string; value: string }[]; urls: string[];
  /** Inline photo, as bytes (the view checks they are a picture before showing them). */
  photo: Uint8Array | null;
}

const unescape = (v: string) => v.replace(/\\([nN,;:\\])/g, (_m, c: string) => (c === 'n' || c === 'N' ? '\n' : c));

function qp(v: string, charset: string | undefined): string {
  const bytes: number[] = [];
  for (let i = 0; i < v.length; i++) {
    if (v[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(v.slice(i + 1, i + 3))) { bytes.push(parseInt(v.slice(i + 1, i + 3), 16)); i += 2; } else bytes.push(v.charCodeAt(i) & 0xff);
  }
  try { return new TextDecoder((charset ?? 'utf-8').toLowerCase()).decode(Uint8Array.from(bytes)); } catch { return new TextDecoder().decode(Uint8Array.from(bytes)); }
}

/** Unfolded content lines (and vCard 2.1's quoted-printable soft breaks), with their parameters. */
export function contentLines(text: string): Prop[] {
  const raw = text.replace(/^﻿/, '').split(/\r?\n/);
  const lines: string[] = [];
  for (const l of raw) {
    const prev = lines[lines.length - 1];
    if ((l.startsWith(' ') || l.startsWith('\t')) && prev !== undefined) lines[lines.length - 1] = prev + l.slice(1);
    else if (prev !== undefined && /ENCODING=QUOTED-PRINTABLE/i.test(prev.slice(0, prev.indexOf(':') + 1 || undefined)) && prev.endsWith('=')) lines[lines.length - 1] = prev.slice(0, -1) + l;
    else lines.push(l);
  }
  const out: Prop[] = [];
  for (const line of lines) {
    // The name and parameters end at the first colon outside quotes.
    let q = false; let i = 0;
    for (; i < line.length; i++) { if (line[i] === '"') q = !q; else if (line[i] === ':' && !q) break; }
    if (i >= line.length) continue;
    const [head, ...ps] = line.slice(0, i).split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/);
    const params: Record<string, string> = {};
    for (const p of ps) {
      const k = p.indexOf('=');
      // vCard 2.1 writes bare types: `TEL;CELL;VOICE:…`.
      if (k < 0) params.type = params.type ? `${params.type},${p}` : p;
      else params[p.slice(0, k).toLowerCase()] = p.slice(k + 1).replace(/^"|"$/g, '');
    }
    let value = line.slice(i + 1);
    if (/^quoted-printable$/i.test(params.encoding ?? '')) value = qp(value, params.charset);
    out.push({ name: head!.split('.').pop()!.toUpperCase(), params, value });
  }
  return out;
}

/** `20261110`, `20261110T090000`, `…Z`, with an optional zone name. */
export function parseWhen(value: string, params: Record<string, string>): When | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi, s, z] = m;
  const date = new Date(Date.UTC(+y!, +mo! - 1, +d!, +(h ?? 0), +(mi ?? 0), +(s ?? 0)));
  return { date, allDay: h === undefined || params.value?.toUpperCase() === 'DATE', zone: z ? null : (params.tzid ?? null), utc: !!z };
}

const person = (p: Prop) => {
  const mail = p.value.replace(/^mailto:/i, '');
  return p.params.cn ? `${p.params.cn} <${mail}>` : mail;
};

export function parseCalendar(text: string): CalendarEvent[] {
  const events: CalendarEvent[] = [];
  let cur: CalendarEvent | null = null;
  let depth = 0; // inside VALARM or VTIMEZONE, the event's own lines stop
  for (const p of contentLines(text)) {
    if (p.name === 'BEGIN') {
      if (p.value.toUpperCase() === 'VEVENT' && !cur) { cur = { summary: '', start: null, end: null, location: '', description: '', organizer: '', attendees: [], repeat: null, url: '', status: '' }; depth = 0; } else if (cur) depth++;
      continue;
    }
    if (p.name === 'END') {
      if (cur && depth === 0 && p.value.toUpperCase() === 'VEVENT') { events.push(cur); cur = null; } else if (cur) depth--;
      continue;
    }
    if (!cur || depth > 0) continue;
    const v = unescape(p.value);
    switch (p.name) {
      case 'SUMMARY': cur.summary = v; break;
      case 'DTSTART': cur.start = parseWhen(p.value, p.params); break;
      case 'DTEND': cur.end = parseWhen(p.value, p.params); break;
      case 'LOCATION': cur.location = v; break;
      case 'DESCRIPTION': cur.description = v; break;
      case 'ORGANIZER': cur.organizer = person(p); break;
      case 'ATTENDEE': cur.attendees.push(person(p)); break;
      case 'URL': cur.url = p.value; break;
      case 'STATUS': cur.status = p.value.toUpperCase(); break;
      case 'RRULE': {
        const r = Object.fromEntries(p.value.split(';').map((kv) => { const [k, x] = kv.split('='); return [k!.toUpperCase(), x ?? '']; }));
        cur.repeat = { freq: (r.FREQ ?? '').toUpperCase(), interval: Number(r.INTERVAL) || 1, count: r.COUNT ? Number(r.COUNT) : null, until: r.UNTIL ? parseWhen(r.UNTIL, {}) : null };
        break;
      }
    }
  }
  return events;
}

/** Base64 to bytes, or empty when it is not base64. */
function fromBase64(s: string): Uint8Array {
  try { const b = atob(s.replace(/\s+/g, '')); return Uint8Array.from(b, (c) => c.charCodeAt(0)); } catch { return new Uint8Array(0); }
}

const typeOf = (p: Prop) => (p.params.type ?? '').toLowerCase().split(',').filter((t) => t && t !== 'pref' && t !== 'voice' && t !== 'internet').join(', ');

export function parseContacts(text: string): Contact[] {
  const out: Contact[] = [];
  let cur: Contact | null = null;
  let n = '';
  for (const p of contentLines(text)) {
    if (p.name === 'BEGIN' && p.value.toUpperCase() === 'VCARD') { cur = { name: '', org: '', title: '', note: '', birthday: '', phones: [], emails: [], addresses: [], urls: [], photo: null }; n = ''; continue; }
    if (p.name === 'END' && p.value.toUpperCase() === 'VCARD' && cur) {
      if (!cur.name && n) cur.name = n;
      out.push(cur); cur = null; continue;
    }
    if (!cur) continue;
    const v = unescape(p.value);
    switch (p.name) {
      case 'FN': cur.name = v; break;
      case 'N': { const [family, given, middle, prefix, suffix] = p.value.split(/(?<!\\);/).map(unescape); n = [prefix, given, middle, family, suffix].filter(Boolean).join(' '); break; }
      case 'ORG': cur.org = p.value.split(/(?<!\\);/).map(unescape).filter(Boolean).join(' · '); break;
      case 'TITLE': cur.title = v; break;
      case 'NOTE': cur.note = v; break;
      case 'BDAY': cur.birthday = v; break;
      case 'TEL': cur.phones.push({ type: typeOf(p), value: v.replace(/^tel:/i, '') }); break;
      case 'EMAIL': cur.emails.push({ type: typeOf(p), value: v }); break;
      case 'ADR': cur.addresses.push({ type: typeOf(p), value: p.value.split(/(?<!\\);/).map(unescape).filter((x) => x.trim()).join(', ') }); break;
      case 'URL': cur.urls.push(v); break;
      case 'PHOTO': {
        const data = /^data:[^,]*;base64,(.*)$/is.exec(p.value);
        if (data) cur.photo = fromBase64(data[1]!);
        else if (/^(b|base64)$/i.test(p.params.encoding ?? '')) cur.photo = fromBase64(p.value);
        break;
      }
    }
  }
  return out;
}
