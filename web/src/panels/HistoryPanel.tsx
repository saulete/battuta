import { useEffect, useRef, useState } from 'preact/hooks';
import { GIT_MAC_TOOLS } from '../../../src/shared/api.ts';
import { t, appState, go, type Route } from '../store.ts';
import { BannerBar, Button, EmptyNotice, Input, StatusBadge } from '../design/primitives.tsx';
import { api, ApiError, type FileOpened } from '../api.ts';
import { showToast } from '../toast.ts';
import { askConfirm } from '../confirm.ts';
import { splitPath, shortDir } from '../file-paths.ts';
import { AS_LABEL, isOldOffice, officeOf, renderedAs } from '../file-views.ts';
import { isOn } from '../modules.ts';
import { CalendarView, ContactsView, MailView, MediaView, PageFrame, TableView, saveAs, sizeLabel } from './FileViews.tsx';
import { JsonTree, XmlTree } from './TreeViews.tsx';
import type { HistoryUsageView, HistoryVersionView } from '../../../src/shared/api.ts';
import '../../styles/history.css';

export const noGitKey = (why: string): 'history.noGitMac' | 'history.noGit' =>
  why === GIT_MAC_TOOLS && isOn('vcs') ? 'history.noGitMac' : 'history.noGit';

/**
 * Historial (spec 6), for people who do not program: each file's versions by date,
 * who changed it, «Ver» (read only, in the same viewers as Ficheros, Office included) and «Volver a
 * esta». The per-file list opens from Ficheros' menu; the tab lists the whole folder and is where
 * Control de versiones would be when the folder has no git (or that module is off).
 */

type Version = HistoryVersionView;
const lang = () => appState.value?.lang ?? 'es';
const DAY = 24 * 60 * 60_000;
const startOfDay = (ms: number) => { const d = new Date(ms); d.setHours(0, 0, 0, 0); return d.getTime(); };
const when = (ms: number) => new Intl.DateTimeFormat(lang(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(ms);
const hour = (ms: number) => new Intl.DateTimeFormat(lang(), { hour: '2-digit', minute: '2-digit' }).format(ms);
/** «Hoy», «Ayer» or the date: the heading of each day. */
function dayLabel(ms: number): string {
  const tr = t.value;
  const today = startOfDay(Date.now());
  const day = startOfDay(ms);
  if (day === today) return tr('history.today');
  if (day === today - DAY) return tr('history.yesterday');
  const s = new Intl.DateTimeFormat(lang(), { weekday: 'long', day: 'numeric', month: 'long' }).format(ms).replace(',', '');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** Who made this version, in words: «Tú», the session by its name, or what there was before. */
export function whoLabel(v: Version, all: Version[] = []): string {
  const tr = t.value;
  const name = v.by.kind === 'session' ? v.by.name || tr('history.aSession') : tr('history.you');
  switch (v.why) {
    case 'turn': return tr('history.whyTurn', { name });
    case 'before-tool': return tr('history.whyBeforeTool', { name });
    case 'save': return tr('history.whySave');
    case 'before-save': return tr('history.whyBeforeSave');
    case 'before-restore': return tr('history.whyBeforeRestore');
    case 'restore': { const from = all.find((x) => x.id === v.from); return from ? tr('history.whyRestore', { when: when(from.at) }) : tr('history.whyRestoreOld'); }
  }
}

/**
 * «Volver a esta»: asks first, with what happens to the version there is now (kept first, so it can
 * come back too). `etag`: the file as the page has it; null asks for it now (the tab), and a file
 * that is gone comes back where it was. A change made in between is never overwritten.
 */
export async function restoreVersion(o: { kind: string; id: string; v: Version; all: Version[]; etag?: string | null; unsaved?: boolean; sessionName?: string; onDone: (path: string) => void }): Promise<void> {
  const tr = t.value;
  let etag = o.etag;
  if (etag === undefined) etag = await api.panel.read(o.kind, o.id, o.v.path).then((f) => f.etag, (e) => (e instanceof ApiError && e.status === 404 ? null : Promise.reject(e))).catch(() => undefined);
  if (etag === undefined) { showToast(tr('files.failed', { detail: '' })); return; }
  const name = splitPath(o.v.path).name;
  const gone = etag === null;
  askConfirm({
    title: gone ? tr('history.restoreGoneTitle', { name }) : tr('history.restoreTitle', { when: when(o.v.at) }),
    body: gone ? tr('history.restoreGoneBody', { when: when(o.v.at) }) : [tr('history.restoreBody', { name }), o.unsaved ? tr('history.restoreUnsaved') : ''].filter(Boolean).join(' '),
    action: tr('history.restore'),
    onYes: async () => {
      let r: Awaited<ReturnType<typeof api.history.restore>>;
      try { r = await api.history.restore(o.kind, o.id, o.v.id, etag); } catch (e) {
        showToast(e instanceof ApiError && e.status === 409 ? tr('history.exists') : tr('files.failed', { detail: e instanceof ApiError ? e.message : '' }));
        return;
      }
      // Gone meanwhile (an empty tag): it says so, and offers to bring this one back where it was.
      if ('conflict' in r && !r.etag && !gone) { void restoreVersion({ ...o, etag: null }); return; }
      if ('conflict' in r) { showToast(tr('history.conflict', { name: o.sessionName ?? tr('files.theSession') })); return; }
      showToast(tr('history.restored', { when: when(o.v.at) }));
      o.onDone(r.path);
    },
  });
}

/** The versions, by day, newest first; each with «Ver» and «Volver a esta». */
function VersionList({ versions, showPath, writable, onView, onRestore, current }: { versions: Version[]; showPath: boolean; writable: boolean; onView: (v: Version) => void; onRestore: (v: Version) => void; /** The one that is the file now: nothing to go back to. */ current?: string | null }) {
  const tr = t.value;
  const days: { day: number; list: Version[] }[] = [];
  for (const v of versions) {
    const day = startOfDay(v.at);
    const last = days[days.length - 1];
    if (last?.day === day) last.list.push(v);
    else days.push({ day, list: [v] });
  }
  return (
    <div class="hist-days">
      {days.map((d) => (
        <section key={d.day} class="hist-day">
          <h3 class="lbl hist-day-title">{dayLabel(d.day)}</h3>
          <ul class="panel hist-list">
            {d.list.map((v) => (
              <li key={v.id} class={`hist-row${current === v.id ? ' on' : ''}`}>
                <span class="mono hist-time">{hour(v.at)}</span>
                <span class="hist-what">
                  {showPath && <span class="hist-file" title={v.path}><span class="mono">{splitPath(v.path).name}</span>{splitPath(v.path).dir && <span class="mono meta tiny">{shortDir(splitPath(v.path).dir)}</span>}</span>}
                  <span class={showPath ? 'meta' : ''}>{whoLabel(v, versions)}</span>
                </span>
                <span class="hist-acts">
                  {current === v.id && <StatusBadge tone="green" class="hist-now">{tr('history.current')}</StatusBadge>}
                  <Button variant="link" onClick={() => onView(v)}>{tr('history.view')}</Button>
                  {writable && current !== v.id && <Button class="hist-restore" onClick={() => onRestore(v)}>{tr('history.restore')}</Button>}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** A version read only, in Ficheros' own viewers: text, document, table, media, Office, email… */
function VersionView({ kind, id, v, all, writable, onBack, onRestore }: { kind: string; id: string; v: Version; all: Version[]; writable: boolean; onBack: () => void; onRestore: (v: Version) => void }) {
  const tr = t.value;
  const [f, setF] = useState<FileOpened | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [officeMod, setOfficeMod] = useState<typeof import('./OfficeView.tsx') | null>(null);
  const [doc, setDoc] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const docRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const ac = new AbortController();
    setF(null); setFailed(null);
    void api.history.file(kind, id, v.id, ac.signal).then(setF, (e) => { if (!ac.signal.aborted) setFailed(e instanceof ApiError ? e.message : ''); });
    return () => ac.abort();
  }, [kind, id, v.id]);
  const rendered = f ? renderedAs(f) : null;
  const reader = f ? officeOf(f) : null;
  const media = f?.preview && f.preview !== 'archive' ? f.preview : null;
  const plainText = !!f && f.text !== null && !media && !rendered;
  useEffect(() => { if ((reader || rendered === 'rtf') && !officeMod) void import('./OfficeView.tsx').then(setOfficeMod, () => {}); }, [reader, rendered]);
  useEffect(() => {
    if (rendered !== 'markdown' || !f?.text) { setDoc(''); return; }
    void import('../lib/markdown.ts').then((m) => setDoc(m.renderMarkdown(f.text ?? '')));
  }, [rendered, f?.etag]);
  // A version's pictures are not files of the folder now: their name instead.
  useEffect(() => {
    for (const img of docRef.current?.querySelectorAll<HTMLImageElement>('img[data-battuta-src]') ?? []) {
      const el = document.createElement('span');
      el.className = 'doc-img-missing meta';
      el.textContent = img.alt || img.dataset.battutaSrc || '';
      img.replaceWith(el);
    }
  }, [doc]);
  // Plain text in the editor, read only, with its highlighting.
  useEffect(() => {
    if (!plainText || !box.current || !f) return;
    let gone = false;
    let ed: { destroy: () => void } | null = null;
    const el = box.current;
    void import('../lib/editor.ts').then((m) => { if (gone) return; el.innerHTML = ''; ed = m.createEditor(el, f.path, f.text ?? '', { readOnly: true, onChange: () => {}, onSave: () => {} }); });
    return () => { gone = true; ed?.destroy(); };
  }, [plainText, f?.etag]);
  const bytes = (s: AbortSignal) => api.history.raw(kind, id, v.id, s);
  const download = () => void api.history.raw(kind, id, v.id).then((b) => saveAs(b, splitPath(v.path).name), () => showToast(tr('files.failed', { detail: '' })));
  return (
    <div class="hist-version">
      <div class="files-bar hist-bar">
        <Button variant="link" onClick={onBack}>‹ {tr('history.title')}</Button>
        <span class="path hist-viewing">{tr('history.viewing', { when: when(v.at), who: whoLabel(v, all) })}</span>
        <Button onClick={download}>{tr('history.download')}</Button>
        {writable && <Button variant="primary" onClick={() => onRestore(v)}>{tr('history.restore')}</Button>}
      </div>
      <p class="file-notice hist-ro">{tr('history.readOnly')}</p>
      {failed !== null && <BannerBar tone="red" role="alert">{tr('files.viewFailed', { detail: failed })}</BannerBar>}
      {!f && failed === null && <p class="meta files-empty">{tr('files.loading')}</p>}
      {f && media && <MediaView kind={media} name={splitPath(f.path).name} version={`${v.id}`} load={(s) => api.history.view(kind, id, v.id, s)} />}
      {f && (reader || rendered === 'rtf') && (officeMod ? <officeMod.OfficeView kind={kind} id={id} file={f} bytes={bytes} /> : <p class="meta files-empty">{tr('files.loading')}</p>)}
      {f && rendered === 'markdown' && <article class="doc" ref={docRef} dangerouslySetInnerHTML={{ __html: doc }} />}
      {f && rendered === 'page' && f.text !== null && <PageFrame html={f.text} title={f.path} note={tr('files.pageNote')} />}
      {f && rendered === 'table' && f.text !== null && <TableView text={f.text} path={f.path} />}
      {f && rendered === 'mail' && <MailView kind={kind} id={id} file={f} bytes={bytes} />}
      {f && rendered === 'calendar' && f.text !== null && <CalendarView text={f.text} />}
      {f && rendered === 'contact' && f.text !== null && <ContactsView text={f.text} />}
      {f && rendered === 'json' && f.text !== null && <JsonTree text={f.text} />}
      {f && rendered === 'xml' && f.text !== null && <XmlTree text={f.text} />}
      {plainText && <div class="editor-box" ref={box} />}
      {f && f.tooBig && !reader && rendered !== 'mail' && rendered !== 'rtf' && <EmptyNotice>{tr('history.tooBig', { size: sizeLabel(f.size) })}</EmptyNotice>}
      {f && f.binary && !media && !reader && <EmptyNotice>{tr(isOldOffice(f.path) ? 'files.officeTitle' : 'history.binary')}</EmptyNotice>}
      {f && rendered && rendered !== 'markdown' && <span class="meta tiny hist-as">{tr(AS_LABEL[rendered])}</span>}
    </div>
  );
}

/** No git: nothing is kept, said instead of an empty list that looks like nothing changed. */
function NoGit({ why }: { why: string }) {
  return <p class="banner hist-nogit" role="status">{t.value(noGitKey(why))}</p>;
}

/** Loads the versions (of one file, or of the folder) and reloads them when asked. */
function useVersions(kind: string, id: string, path: string | undefined, refresh: number) {
  const [list, setList] = useState<{ versions: Version[]; days: number; current?: string | null; noGit?: string | null } | null>(null);
  useEffect(() => {
    const ac = new AbortController();
    void api.history.list(kind, id, path, ac.signal).then(setList, () => { if (!ac.signal.aborted) setList({ versions: [], days: 90 }); });
    return () => ac.abort();
  }, [kind, id, path, refresh]);
  return list;
}

/**
 * Whether the Historial tab has something to show for a folder: versions, or the line that says
 * why none are kept (no git). `null` while it is not known (or the read failed): the tab stays.
 * Read again when `refresh` changes (a turn ends, a file is saved) until it has something; then
 * never again (versions are not taken away while the page is open).
 */
export function useHasVersions(kind: string, id: string | null, refresh: number | string): boolean | null {
  const [has, setHas] = useState<{ of: string; has: boolean } | null>(null);
  const known = !!id && has?.of === id && has.has;
  useEffect(() => {
    if (!id || !isOn('history') || known) return;
    const ac = new AbortController();
    void api.history.list(kind, id, undefined, ac.signal).then(
      // An answer without its list says nothing: the tab stays as if not known.
      (l) => { if (Array.isArray(l?.versions)) setHas({ of: id, has: l.versions.length > 0 || !!l.noGit }); },
      () => {},
    );
    return () => ac.abort();
  }, [kind, id, refresh, known]);
  return id && has?.of === id ? has.has : null;
}

/**
 * The history of the file open in Ficheros, in place of its view: «Ver» opens a version read only,
 * «Volver a esta» checks against the version the panel has (`etag`) and reopens the file after.
 */
export function FileHistory({ kind, id, path, etag, writable, unsaved, sessionName, onClose, onRestored }: { kind: string; id: string; path: string; etag: string; writable: boolean; unsaved: boolean; sessionName?: string; onClose: () => void; onRestored: (path: string) => void }) {
  const tr = t.value;
  const [refresh, setRefresh] = useState(0);
  const list = useVersions(kind, id, path, refresh);
  const [viewing, setViewing] = useState<Version | null>(null);
  const restore = (v: Version) => void restoreVersion({ kind, id, v, all: list?.versions ?? [], etag, unsaved, ...(sessionName ? { sessionName } : {}), onDone: (p) => { setViewing(null); setRefresh((n) => n + 1); onRestored(p); } });
  if (viewing) return <VersionView kind={kind} id={id} v={viewing} all={list?.versions ?? []} writable={writable} onBack={() => setViewing(null)} onRestore={restore} />;
  return (
    <div class="hist-file-panel">
      <div class="files-bar hist-bar">
        <span class="path hist-title">{tr('history.fileTitle', { name: splitPath(path).name })}</span>
        <Button onClick={onClose}>{tr('history.close')}</Button>
      </div>
      <div class="hist-body">
        {list && !list.noGit && <p class="meta hist-intro">{tr('history.intro', { days: list.days })}</p>}
        {list?.noGit && <NoGit why={list.noGit} />}
        {!list && <p class="meta files-empty">{tr('files.loading')}</p>}
        {list && list.versions.length === 0 && <EmptyNotice class="hist-empty">{tr('history.empty')}</EmptyNotice>}
        {list && list.versions.length > 0 && <VersionList versions={list.versions} showPath={false} writable={writable} onView={setViewing} onRestore={restore} current={list.current ?? null} />}
        <p class="meta tiny hist-not">{tr('history.notKept')}</p>
      </div>
    </div>
  );
}

/**
 * The Historial tab: every version of the folder by date, with the file's name. For a folder without
 * git (or with Control de versiones off); a line says git is there for whoever programs.
 */
export function HistoryTab({ kind, id, writable, route }: { kind: string; id: string; writable: boolean; route: Route }) {
  const tr = t.value;
  const [refresh, setRefresh] = useState(0);
  const list = useVersions(kind, id, undefined, refresh);
  const [viewing, setViewing] = useState<Version | null>(null);
  // Kept fresh while it is on screen: a session's turn adds versions.
  useEffect(() => { const timer = setInterval(() => { if (!document.hidden && !viewing) setRefresh((n) => n + 1); }, 10_000); return () => clearInterval(timer); }, [viewing]);
  const restore = (v: Version) => void restoreVersion({ kind, id, v, all: list?.versions ?? [], onDone: () => { setViewing(null); setRefresh((n) => n + 1); } });
  return (
    <div class="hist-tab">
      {viewing ? <VersionView kind={kind} id={id} v={viewing} all={list?.versions ?? []} writable={writable} onBack={() => setViewing(null)} onRestore={restore} /> : (
        <div class="hist-body">
          <h2 class="h2">{tr('history.title')}</h2>
          {list && !list.noGit && <p class="meta hist-intro">{tr('history.intro', { days: list.days })}</p>}
          {list?.noGit && <NoGit why={list.noGit} />}
          {!list && <p class="meta files-empty">{tr('files.loading')}</p>}
          {list && list.versions.length === 0 && <EmptyNotice class="hist-empty">{tr('history.emptyFolder')}</EmptyNotice>}
          {list && list.versions.length > 0 && <VersionList versions={list.versions} showPath writable={writable} onView={setViewing} onRestore={restore} />}
          <p class="meta tiny hist-not">{tr('history.notKept')}</p>
          {isOn('vcs') && writable && <p class="meta tiny hist-git">{tr('history.gitHint')} <Button variant="link" onClick={() => go(route, id, 'git')}>{tr('history.gitLink')}</Button></p>}
        </div>
      )}
    </div>
  );
}

/** What Estado says of it: the size, how many folders and how long it keeps; the biggest by name. */
export function useHistoryUsage(): HistoryUsageView | null {
  const [u, setU] = useState<HistoryUsageView | null>(null);
  const on = isOn('history');
  useEffect(() => { if (on) void api.history.usage().then(setU, () => setU(null)); else setU(null); }, [on]);
  return u;
}
export function historyStatus(u: HistoryUsageView): { detail: string; fix?: string } {
  const tr = t.value;
  const size = sizeLabel(u.bytes);
  const n = u.folders.length;
  if (!n) return { detail: tr('status.historyNone', { days: u.days }) };
  const top = u.folders.slice(0, 3).map((f) => `${f.name ?? splitPath(f.path).name} ${sizeLabel(f.bytes)}`);
  if (n > 3) top.push(tr('status.historyMore', { n: n - 3 }));
  return { detail: tr(n === 1 ? 'status.historyDetailOne' : 'status.historyDetail', { size, n, days: u.days }), fix: top.join(' · ') };
}

/** Ajustes › Historial: how many days versions are kept, and what it takes. */
export function HistorySettings() {
  const tr = t.value;
  const u = useHistoryUsage();
  const [days, setDays] = useState<string>('');
  useEffect(() => { if (u) setDays(String(u.days)); }, [u?.days]);
  const save = async () => {
    const n = Math.round(Number(days));
    if (!Number.isFinite(n) || n < 1 || n > 3650) { setDays(String(u?.days ?? 90)); return; }
    try { const r = await api.history.setDays(n); setDays(String(r.days)); showToast(tr('history.settingsSaved', { days: r.days })); } catch { showToast(tr('files.failed', { detail: '' })); }
  };
  if (!u) return null;
  return (
    <section class="st-section">
      <div class="st-line">
        <label class="st-label" for="history-days">{tr('history.settingsDays')}</label>
        <Input id="history-days" class="hist-days-input" type="number" min={1} max={3650} value={days} onInput={(e) => setDays((e.target as HTMLInputElement).value)} onChange={() => void save()} />
        <span class="meta">{tr('history.settingsDaysUnit')}</span>
      </div>
      <span class="meta">{tr('history.settingsNote')}</span>
      <span class="meta">{tr(u.folders.length === 1 ? 'history.sizeOne' : 'history.size', { size: sizeLabel(u.bytes), n: u.folders.length })}</span>
      <span class="meta tiny">{tr('history.notKept')}</span>
    </section>
  );
}
