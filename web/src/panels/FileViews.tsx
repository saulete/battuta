import { Fragment } from 'preact';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { t, appState } from '../store.ts';
import { BannerBar, Button, EmptyNotice, SegmentedControl } from '../design/primitives.tsx';
import { api, ApiError, type ArchiveEntry, type FileOpened } from '../api.ts';
import { detectSeparator, isNumeric, parseCsv } from '../lib/formats/csv.ts';
import { MAX_MAIL, parseMail, pictureType, type Mail } from '../lib/formats/mail.ts';
import { parseCalendar, parseContacts, type When } from '../lib/formats/cards.ts';
import { PAGE_SANDBOX, pageDoc } from '../lib/formats/page.ts';
import { splitPath, shortDir } from '../file-paths.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';

/**
 * The views of Ficheros beyond text (spec 6): media, a page, a table, an email, calendar and
 * contact cards and a ZIP archive. Everything the file says is shown as text (Preact escapes it);
 * HTML only inside the sandboxed frame of `PageFrame`; bytes only from a blob: of a checked type.
 */
export type MediaKind = 'image' | 'pdf' | 'audio' | 'video';
/** Reads the bytes to show (aborted when the view goes away). */
export interface Loader { (signal: AbortSignal): Promise<Blob> }

const locale = () => appState.value?.lang ?? (document.documentElement.lang || 'en');

export function sizeLabel(n: number): string {
  const nf = new Intl.NumberFormat(locale(), { maximumFractionDigits: 1 });
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${nf.format(Math.max(1, Math.round(n / 1024)))} KB`;
  return `${nf.format(n / 1024 / 1024)} MB`;
}

/** Saves bytes with a name (always as a download: never opened by the browser as a page). */
export function saveAs(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob.type === 'application/octet-stream' ? blob : new Blob([blob], { type: 'application/octet-stream' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  // Long enough for a big file: the browser may still be reading the blob when the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const MEDIA: Record<string, MediaKind> = {
  pdf: 'pdf', png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', avif: 'image', bmp: 'image', ico: 'image', svg: 'image',
  mp3: 'audio', wav: 'audio', m4a: 'audio', ogg: 'audio', oga: 'audio', opus: 'audio', flac: 'audio',
  mp4: 'video', m4v: 'video', webm: 'video', mov: 'video',
};
/** What the viewer would show a file of this name as (the server checks the bytes). */
export const mediaKindOf = (name: string): MediaKind | null => MEDIA[name.split('.').pop()?.toLowerCase() ?? ''] ?? null;

/**
 * Media in the page: its bytes read with the session header and shown from a blob:, a picture in
 * an <img> (an SVG too, so it never runs anything), a PDF in the browser's viewer, audio and video
 * with the browser's own controls. Read again when `version` changes.
 */
export function MediaView({ kind, name, load, version }: { kind: MediaKind; name: string; load: Loader; version: string }) {
  const tr = t.value;
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    let made: string | null = null;
    setFailed(null);
    setUrl(null);
    void load(ac.signal).then((blob) => {
      if (ac.signal.aborted) return;
      made = URL.createObjectURL(blob);
      setUrl(made);
    }, (e) => { if (!ac.signal.aborted) setFailed(e instanceof ApiError ? e.message : ''); });
    return () => { ac.abort(); if (made) URL.revokeObjectURL(made); };
  }, [version]);
  if (failed !== null) return <BannerBar tone="red" role="alert">{tr('files.viewFailed', { detail: failed })}</BannerBar>;
  if (!url) return <p class="meta files-empty">{tr('files.loading')}</p>;
  // The browser's own PDF viewer, with its toolbar and pages (preferred).
  if (kind === 'pdf') return <iframe class="file-view pdf-view" src={url} title={name} />;
  if (kind === 'audio') return <div class="file-view media-view"><audio controls src={url} aria-label={name} /></div>;
  if (kind === 'video') return <div class="file-view media-view"><video controls src={url} aria-label={name} /></div>;
  return <div class="file-view image-view"><img src={url} alt={name} /></div>;
}

/** Bytes that are a picture (checked by their first bytes), from a blob:. */
function BlobImage({ bytes, alt, class: cls }: { bytes: Uint8Array; alt: string; class?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const type = pictureType(bytes);
    if (!type) return;
    const u = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [bytes]);
  return url ? <img class={cls} src={url} alt={alt} /> : null;
}

/** An HTML page in the sandboxed frame (see `lib/formats/page.ts`). */
export function PageFrame({ html, title, note }: { html: string; title: string; note: string }) {
  const doc = useMemo(() => pageDoc(html), [html]);
  return (
    <>
      <p class="meta tiny view-note">{note}</p>
      <iframe class="file-view page-view" sandbox={PAGE_SANDBOX} referrerpolicy="no-referrer" srcdoc={doc} title={title} />
    </>
  );
}

const MAX_COLS = 100;
const STEP = 500;

/** The most rows of a table that go to paper (`all`). */
export const PRINT_ROWS = 10_000;
/** A number as the page's language writes it (10.000, 10,000). */
export const countLabel = (n: number) => new Intl.NumberFormat(locale()).format(n);

/** How many rows a table has under its header. */
export function tableRows(text: string, path: string): number {
  const { sep, skip } = detectSeparator(text, path);
  return Math.max(0, parseCsv(text.slice(skip), sep).rows.length - 1);
}

/**
 * CSV and TSV as a table: the first row is the header; the first rows only, then «Ver más».
 * `all`: for paper, every row up to `PRINT_ROWS`, and a line at the end when there were more.
 */
export function TableView({ text, path, all = false }: { text: string; path: string; all?: boolean }) {
  const tr = t.value;
  const [shown, setLimit] = useState(STEP);
  const limit = all ? PRINT_ROWS : shown;
  const { sep, skip } = useMemo(() => detectSeparator(text, path), [text, path]);
  const { rows, more } = useMemo(() => parseCsv(text.slice(skip), sep, limit + 1), [text, sep, skip, limit]);
  const [head, ...body] = rows;
  const widest = useMemo(() => rows.reduce((m, r) => Math.max(m, r.length), 0), [rows]);
  const cols = Math.min(MAX_COLS, widest);
  // A column is right-aligned when most of its filled cells are numbers.
  const numeric = useMemo(() => Array.from({ length: cols }, (_, i) => {
    let filled = 0; let nums = 0;
    for (const r of body.slice(0, 200)) { const c = r[i]; if (c && c.trim()) { filled++; if (isNumeric(c)) nums++; } }
    return filled > 0 && nums / filled > 0.6;
  }), [rows, cols]);
  if (!head) return <EmptyNotice>{tr('files.noText')}</EmptyNotice>;
  const range = Array.from({ length: cols }, (_, i) => i);
  return (
    <div class="table-view">
      <p class="meta tiny view-note">
        {tr('files.tableInfo', { rows: more ? `${body.length}+` : String(body.length), sep: sep === '\t' ? tr('files.tabName') : `«${sep}»` })}
        {widest > MAX_COLS && ` · ${tr('files.moreCols', { n: String(MAX_COLS) })}`}
      </p>
      <div class="table-scroll">
        <table class="data-table">
          <thead><tr><th class="rn" aria-hidden="true" />{range.map((i) => <th key={i}>{head[i] ?? ''}</th>)}</tr></thead>
          <tbody>
            {body.map((r, ri) => (
              <tr key={ri}><td class="rn mono">{ri + 1}</td>{range.map((i) => <td key={i} class={numeric[i] ? 'num' : undefined}>{r[i] ?? ''}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
      {more && !all && <Button variant="link" class="more-rows" onClick={() => setLimit(limit * 4)}>{tr('files.moreRows')}</Button>}
      {more && all && <p class="print-note">{tr('files.printRowsCut', { n: countLabel(PRINT_ROWS), total: countLabel(tableRows(text, path)) })}</p>}
      {widest > MAX_COLS && all && <p class="print-note">{tr('files.moreCols', { n: String(MAX_COLS) })}</p>}
    </div>
  );
}

/** Pictures the HTML of an email names by `cid:`, as data: URLs the frame's policy allows. */
function withInlinePictures(html: string, mail: Mail): { html: string; used: Set<string> } {
  const used = new Set<string>();
  const byCid = new Map(mail.attachments.filter((a) => a.cid && pictureType(a.bytes)).map((a) => [a.cid!.toLowerCase(), a]));
  const out = html.replace(/cid:([^"'\s)>]+)/gi, (m, raw: string) => {
    let id = raw;
    try { id = decodeURIComponent(raw); } catch { /* as written */ }
    const a = byCid.get(id.toLowerCase());
    if (!a) return m;
    used.add(a.cid!);
    let bin = '';
    for (let i = 0; i < a.bytes.length; i += 0x8000) bin += String.fromCharCode(...a.bytes.subarray(i, i + 0x8000));
    return `data:${pictureType(a.bytes)};base64,${btoa(bin)}`;
  });
  return { html: out, used };
}

const htmlToText = (html: string) => new DOMParser().parseFromString(html, 'text/html').body?.textContent?.replace(/\n{3,}/g, '\n\n').trim() ?? '';

/** A saved email: who, when, the subject, its body and its attachments. */
/** `bytes`: where the email comes from when it is not the file on disk (a version kept by Historial). */
export function MailView({ kind, id, file, bytes }: { kind: string; id: string; file: FileOpened; bytes?: Loader }) {
  const tr = t.value;
  const [mail, setMail] = useState<Mail | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [as, setAs] = useState<'html' | 'text'>('html');
  const [shown, setShown] = useState<number | null>(null);
  useEffect(() => {
    setMail(null); setFailed(null); setShown(null);
    if (file.size > MAX_MAIL) return;
    const ac = new AbortController();
    void (bytes ? bytes(ac.signal) : api.panel.download(kind, id, file.path, ac.signal)).then((b) => b.arrayBuffer()).then((buf) => setMail(parseMail(new Uint8Array(buf))), (e) => { if (!ac.signal.aborted) setFailed(e instanceof ApiError ? e.message : ''); });
    return () => ac.abort();
  }, [file.path, file.etag]);
  const body = useMemo(() => (mail?.html ? withInlinePictures(mail.html, mail) : null), [mail]);
  if (file.size > MAX_MAIL) return <EmptyNotice>{tr('files.mailTooBig', { size: sizeLabel(file.size) })}</EmptyNotice>;
  if (failed !== null) return <BannerBar tone="red" role="alert">{tr('files.viewFailed', { detail: failed })}</BannerBar>;
  if (!mail) return <p class="meta files-empty">{tr('files.loading')}</p>;
  const listed = mail.attachments.map((a, i) => ({ a, i })).filter(({ a }) => !(a.cid && body?.used.has(a.cid)));
  const rows: [Key, string][] = [['files.mailFrom', mail.from], ['files.mailTo', mail.to], ['files.mailCc', mail.cc], ['files.mailDate', mail.date]];
  const showHtml = !!body && as === 'html';
  const text = mail.text ?? (mail.html ? htmlToText(mail.html) : '');
  return (
    <div class="mail-view">
      <header class="mail-head">
        <h2 class="mail-subject">{mail.subject || tr('files.mailNoSubject')}</h2>
        <dl class="mail-meta">{rows.filter(([, v]) => v).map(([k, v]) => <Fragment key={k}><dt>{tr(k)}</dt><dd>{v}</dd></Fragment>)}</dl>
        {body && (
          <SegmentedControl
            label={tr('files.mailView')}
            value={as}
            onChange={setAs}
            options={[
              { value: 'html', label: tr('files.mailHtml') },
              { value: 'text', label: tr('files.mailText') },
            ]}
          />
        )}
      </header>
      {listed.length > 0 && (
        <section class="mail-attachments">
          <h3 class="label">{tr('files.attachments')}</h3>
          <ul>
            {listed.map(({ a, i }) => (
              <li key={i}>
                <span class="mono grow">{a.name}</span>
                <span class="meta">{sizeLabel(a.size)}</span>
                {pictureType(a.bytes) && <Button variant="link" onClick={() => setShown(shown === i ? null : i)}>{tr(shown === i ? 'files.hide' : 'files.show')}</Button>}
                <Button variant="link" onClick={() => saveAs(new Blob([a.bytes as Uint8Array<ArrayBuffer>]), a.name)}>{tr('files.download')}</Button>
                {shown === i && <BlobImage class="mail-picture" bytes={a.bytes} alt={a.name} />}
              </li>
            ))}
          </ul>
        </section>
      )}
      {showHtml ? <PageFrame html={body!.html} title={mail.subject} note={tr('files.mailBlocked')} /> : <pre class="mail-text">{text || tr('files.noText')}</pre>}
    </div>
  );
}

/** Wall times of a named zone and floating times are shown as written; UTC ones in local time. */
function formatWhen(w: When, part: 'full' | 'time'): string {
  const tz = w.utc ? {} : { timeZone: 'UTC' };
  const opts: Intl.DateTimeFormatOptions = part === 'time' ? { timeStyle: 'short', ...tz } : w.allDay ? { dateStyle: 'full', timeZone: 'UTC' } : { dateStyle: 'full', timeStyle: 'short', ...tz };
  return new Intl.DateTimeFormat(locale(), opts).format(w.date) + (w.zone && part === 'full' && !w.allDay ? ` (${w.zone})` : '');
}
const dayOf = (w: When) => new Intl.DateTimeFormat('en-CA', w.utc ? {} : { timeZone: 'UTC' }).format(w.date);

function whenText(start: When | null, end: When | null, allDay: string): string {
  if (!start) return '';
  if (start.allDay) {
    // An all-day DTEND is the day after the last one.
    const last = end && end.allDay ? { ...end, date: new Date(end.date.getTime() - 86_400_000) } : null;
    return last && dayOf(last) !== dayOf(start) ? `${formatWhen(start, 'full')} – ${formatWhen(last, 'full')}` : `${formatWhen(start, 'full')} · ${allDay}`;
  }
  if (!end) return formatWhen(start, 'full');
  return dayOf(end) === dayOf(start) && end.zone === start.zone ? `${formatWhen(start, 'full')} – ${formatWhen(end, 'time')}` : `${formatWhen(start, 'full')} – ${formatWhen(end, 'full')}`;
}

export function CalendarView({ text }: { text: string }) {
  const tr = t.value;
  const events = useMemo(() => parseCalendar(text), [text]);
  if (!events.length) return <EmptyNotice>{tr('files.noEvents')}</EmptyNotice>;
  return (
    <div class="cards-view">
      {events.map((e, i) => {
        const r = e.repeat;
        const known = r && ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(r.freq);
        const repeat = r ? [
          known ? tr(`files.repeat${r.freq}${r.interval > 1 ? 'n' : ''}` as Key, { n: String(r.interval) }) : tr('files.repeatOther'),
          r.count ? tr('files.repeatCount', { n: String(r.count) }) : '',
          r.until ? tr('files.repeatUntil', { date: formatWhen({ ...r.until, allDay: true }, 'full') }) : '',
        ].filter(Boolean).join(', ') : '';
        return (
          <article key={i} class={`card-item${e.status === 'CANCELLED' ? ' cancelled' : ''}`}>
            <h3>{e.summary || '—'}{e.status === 'CANCELLED' && <span class="badge">{tr('files.cancelled')}</span>}</h3>
            <p class="card-when">{whenText(e.start, e.end, tr('files.allDay'))}</p>
            {repeat && <p class="meta">{repeat}</p>}
            <dl class="card-facts">
              {e.location && <><dt>{tr('files.where')}</dt><dd>{e.location}</dd></>}
              {e.organizer && <><dt>{tr('files.organizer')}</dt><dd>{e.organizer}</dd></>}
              {e.attendees.length > 0 && <><dt>{tr('files.attendees')}</dt><dd>{e.attendees.join(', ')}</dd></>}
              {e.url && <><dt>{tr('files.web')}</dt><dd class="mono">{e.url}</dd></>}
            </dl>
            {e.description && <p class="card-desc">{e.description}</p>}
          </article>
        );
      })}
    </div>
  );
}

const MAX_PHOTO = 5 * 1024 * 1024;
/** vCard types people read (`cell`, `work`…) in the page's language; others as written. */
const VCARD_TYPES: Record<string, Key> = { cell: 'files.typeCell', mobile: 'files.typeCell', work: 'files.typeWork', home: 'files.typeHome', fax: 'files.typeFax', main: 'files.typeMain', other: 'files.typeOther' };

export function ContactsView({ text }: { text: string }) {
  const tr = t.value;
  const contacts = useMemo(() => parseContacts(text), [text]);
  if (!contacts.length) return <EmptyNotice>{tr('files.noContacts')}</EmptyNotice>;
  const kind = (type: string) => type.split(', ').map((x) => (VCARD_TYPES[x] ? tr(VCARD_TYPES[x]) : x)).join(', ');
  const typed = (list: { type: string; value: string }[], k: Key) => list.map((x, i) => <Fragment key={`${k}${i}`}><dt>{tr(k)}</dt><dd>{x.value}{x.type && <span class="meta"> · {kind(x.type)}</span>}</dd></Fragment>);
  return (
    <div class="cards-view">
      {contacts.map((c, i) => (
        <article key={i} class="card-item contact">
          <div class="contact-top">
            {c.photo && c.photo.length <= MAX_PHOTO && <BlobImage class="contact-photo" bytes={c.photo} alt={c.name} />}
            <div>
              <h3>{c.name || '—'}</h3>
              {(c.title || c.org) && <p class="meta">{[c.title, c.org].filter(Boolean).join(' · ')}</p>}
            </div>
          </div>
          <dl class="card-facts">
            {typed(c.phones, 'files.phone')}
            {typed(c.emails, 'files.email')}
            {typed(c.addresses, 'files.address')}
            {c.urls.map((u, j) => <Fragment key={`u${j}`}><dt>{tr('files.web')}</dt><dd class="mono">{u}</dd></Fragment>)}
            {c.birthday && <><dt>{tr('files.birthday')}</dt><dd>{c.birthday}</dd></>}
          </dl>
          {c.note && <p class="card-desc">{c.note}</p>}
        </article>
      ))}
    </div>
  );
}

/** One entry of an archive: media in the viewer, text read only, or «Descargar». */
function EntryView({ kind, id, file, entry, onClose }: { kind: string; id: string; file: FileOpened; entry: ArchiveEntry; onClose: () => void }) {
  const tr = t.value;
  const { name } = splitPath(entry.name);
  const media = mediaKindOf(name);
  const [text, setText] = useState<{ text: string | null; binary: boolean; tooBig: boolean } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    setText(null); setFailed(null);
    if (media || entry.encrypted || !entry.supported) return;
    const ac = new AbortController();
    void api.panel.archiveText(kind, id, file.path, entry.index, ac.signal).then(setText, (e) => { if (!ac.signal.aborted) setFailed(e instanceof ApiError ? e.message : ''); });
    return () => ac.abort();
  }, [file.path, file.etag, entry.index]);
  const download = () => void api.panel.archiveEntry(kind, id, file.path, entry.index, 'raw').then((b) => saveAs(b, name), (e) => setFailed(e instanceof ApiError ? e.message : ''));
  return (
    <section class="archive-entry">
      <div class="files-bar">
        <span class="mono path">{entry.name}</span>
        {entry.supported && <Button onClick={download}>{tr('files.download')}</Button>}
        <Button variant="ghost" onClick={onClose}>{tr('files.close')}</Button>
      </div>
      {entry.encrypted ? <EmptyNotice>{tr('files.encrypted')}</EmptyNotice>
        : !entry.supported ? <EmptyNotice>{tr('files.unsupported')}</EmptyNotice>
        : failed !== null ? <BannerBar tone="red" role="alert">{tr('files.viewFailed', { detail: failed })}</BannerBar>
        : media ? <MediaView kind={media} name={name} version={`${file.etag}:${entry.index}`} load={(s) => api.panel.archiveEntry(kind, id, file.path, entry.index, 'view', s)} />
        : !text ? <p class="meta files-empty">{tr('files.loading')}</p>
        : text.tooBig ? <EmptyNotice>{tr('files.tooBig', { size: sizeLabel(entry.size) })}</EmptyNotice>
        : text.binary || text.text === null ? <EmptyNotice>{tr('files.binary')}</EmptyNotice>
        : <pre class="entry-text mono">{text.text}</pre>}
    </section>
  );
}

/** A ZIP archive: what it holds (nothing is extracted), and one entry at a time. */
export function ArchiveView({ kind, id, file }: { kind: string; id: string; file: FileOpened }) {
  const tr = t.value;
  const [list, setList] = useState<{ entries: ArchiveEntry[]; total: number } | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [open, setOpen] = useState<ArchiveEntry | null>(null);
  useEffect(() => {
    setList(null); setFailed(null); setOpen(null);
    const ac = new AbortController();
    void api.panel.archive(kind, id, file.path, ac.signal).then(setList, (e) => { if (!ac.signal.aborted) setFailed(e instanceof ApiError ? e.message : ''); });
    return () => ac.abort();
  }, [file.path, file.etag]);
  if (failed !== null) return <BannerBar tone="red" role="alert">{tr('files.archiveFailed', { detail: failed })}</BannerBar>;
  if (!list) return <p class="meta files-empty">{tr('files.loading')}</p>;
  const files = list.entries.filter((e) => !e.dir).length;
  // Folders count whether the archive lists them or only names files inside them.
  const folders = new Set<string>();
  for (const e of list.entries) {
    const parts = e.name.replace(/\/$/, '').split('/');
    for (let i = 1; i < parts.length + (e.dir ? 1 : 0); i++) folders.add(parts.slice(0, i).join('/'));
  }
  const dirs = folders.size;
  return (
    <div class="archive-view">
      <p class="meta tiny view-note">
        {tr('files.archiveInfo', { files: String(files), dirs: String(dirs) })}
        {list.total > list.entries.length && ` · ${tr('files.archiveMore', { n: String(list.entries.length), total: String(list.total) })}`}
      </p>
      <div class="archive-list">
        <table class="data-table archive-table">
          <tbody>
            {list.entries.map((e) => {
              const { dir, name } = splitPath(e.name.replace(/\/$/, ''));
              return (
                <tr key={e.index} class={open?.index === e.index ? 'on' : undefined}>
                  <td>
                    {e.dir ? <span class="mono tree-dir">{e.name}</span> : (
                      <button type="button" class="archive-name" onClick={() => setOpen(e)} title={e.name}>
                        <span class="mono">{name}</span>{dir && <span class="mono tree-dir">{shortDir(dir)}</span>}
                      </button>
                    )}
                  </td>
                  <td class="num meta">{e.dir ? '' : sizeLabel(e.size)}</td>
                  <td class="meta">{e.mtime ? e.mtime.replace('T', ' ').slice(0, 16) : ''}</td>
                  <td class="meta">{e.encrypted ? tr('files.encrypted').split(':')[0] : ''}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {open ? <EntryView kind={kind} id={id} file={file} entry={open} onClose={() => setOpen(null)} /> : <EmptyNotice>{tr('files.pickEntry')}</EmptyNotice>}
    </div>
  );
}
