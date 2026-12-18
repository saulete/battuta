import { Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../store.ts';
import { api, ApiError } from '../api.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { Button, Checkbox, Dialog, Field, Input, StatusBadge } from '../design/primitives.tsx';
import type { FolderListingView } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';

/** One part of the path: its name, the path up to it, and the separator shown before it (none after `/`). */
export interface Crumb { name: string; path: string; sep: string | null }

/** The parts of a full path, each with the path up to it: `/`, `/a`, `/a/b` (or `C:`, `C:\a`). */
export function crumbs(path: string): Crumb[] {
  const windows = /^[A-Za-z]:[\\/]/.test(path);
  const parts = path.split(/[\\/]/).filter(Boolean);
  if (windows) {
    const drive = parts.shift()!;
    const out: Crumb[] = [{ name: drive, path: `${drive}\\`, sep: null }];
    let acc = drive;
    for (const p of parts) { acc += `\\${p}`; out.push({ name: p, path: acc, sep: '\\' }); }
    return out;
  }
  // The root is `/` itself: the first part after it needs no separator of its own.
  const out: Crumb[] = [{ name: '/', path: '/', sep: null }];
  let acc = '';
  for (const p of parts) { acc += `/${p}`; out.push({ name: p, path: acc, sep: out.length > 1 ? '/' : null }); }
  return out;
}

/** A full path, on POSIX (`/…`) or on Windows (`C:\…`); anything else is never asked for. */
const isFullPath = (p: string) => p.startsWith('/') || /^[A-Za-z]:[\\/]/.test(p);

/** Why the path in the field was not opened, when the server said so. */
const startNotice = (e: unknown): Key | null =>
  e instanceof ApiError && e.status === 400 ? (e.message === 'forbidden' ? 'projects.pickerStartForbidden' : 'projects.pickerStartMissing') : null;

const errorKey = (e: unknown): Key =>
  e instanceof ApiError && e.status === 400 ? (e.message === 'forbidden' ? 'projects.forbidden' : 'projects.badFolder') : 'newSession.errorGeneric';

/**
 * The folder browser of «Carpeta de este equipo» (spec 6): the folders of the computer
 * Battuta runs on, from the projects folder (or `start`), to enter with a click, go up and pick one.
 * A pasted path opens through the same request, so it is checked the same way. Esc is the caller's.
 */
export function FolderPicker({ start, onPick, onClose, files, seeFiles, accept, title }: {
  start: string | null; onPick: (path: string) => void; onClose: () => void;
  /** Also list the folder's plain files and let the person pick one of them. */
  files?: boolean;
  /** Choosing a folder: its plain files are listed too, muted and never offered, so a folder of files does not look empty. */
  seeFiles?: boolean;
  /** The extensions of the files it takes (lowercase, like `.csv`); the rest are not offered. */
  accept?: string[];
  /** The dialog's title: a folder's, the page's own, or a file's. */
  title?: Key;
}) {
  const tr = t.value;
  const [view, setView] = useState<FolderListingView | null>(null);
  const [err, setErr] = useState<Key | null>(null);
  /** The file picked in this folder (a file picker), by its path; gone when another folder opens. */
  const [file, setFile] = useState<string | null>(null);
  // Why the path in the field was not where it opened; gone at the next folder opened.
  const [notice, setNotice] = useState<Key | null>(null);
  const [busy, setBusy] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [typed, setTyped] = useState('');
  const box = useRef<HTMLDivElement>(null);
  const choose = useRef<HTMLButtonElement>(null);
  const asked = useRef(0);

  /**
   * Opens a folder; only the latest request counts (an older answer arriving last is dropped).
   * `fallback`: on failure, the projects folder instead, saying why. `focus`: move to the first
   * folder once listed (not when the reload comes from the hidden-folders box). `undo`: run when it
   * fails. `notice`: the line to show once listed. Any other folder asked for takes the line away,
   * whether it opens or not; `keep`: the same folder again (the hidden-folders box), the line stays.
   */
  const open = async (path: string | null, o: { hidden?: boolean; fallback?: boolean; focus?: boolean; undo?: () => void; notice?: Key | null; keep?: boolean } = {}) => {
    const withHidden = o.hidden ?? hidden;
    setFile(null);
    const n = ++asked.current;
    if (!o.keep) setNotice(null);
    setBusy(true);
    try {
      const v = await api.browseFolders(path, withHidden, files === true || seeFiles === true);
      if (n !== asked.current) return;
      setView(v);
      setErr(null);
      if (o.notice) setNotice(o.notice);
      // Keyboard and screen readers land on the first folder, or on «Elegir esta carpeta».
      if (o.focus !== false) requestAnimationFrame(() => ((box.current?.querySelector('.picker-row') as HTMLElement | null) ?? choose.current)?.focus());
    } catch (e) {
      if (n !== asked.current) return;
      // A starting path that does not work (what was typed in the field): the projects folder
      // instead, saying why when the server did (not there or not a folder, or forbidden).
      if (o.fallback) { void open(null, { hidden: withHidden, notice: startNotice(e) }); return; }
      o.undo?.();
      setErr(errorKey(e));
    } finally {
      if (n === asked.current) setBusy(false);
    }
  };
  useEffect(() => {
    // Not a full path (`informes`, `~/proyectos`): not asked for, the projects folder says so.
    if (start !== null && !isFullPath(start)) void open(null, { hidden: false, notice: 'projects.pickerStartRelative' });
    else void open(start, { hidden: false, fallback: start !== null });
  }, []);

  const go = (e: Event) => { e.preventDefault(); if (typed.trim()) void open(typed.trim()); };
  const mark = (on: boolean, key: Key, tone: 'accent' | 'neutral' = 'neutral', cls = '') => (on
    ? <StatusBadge tone={tone} class={`picker-mark ${cls}`.trim()}>{tr(key)}</StatusBadge>
    : null);
  return (
    <Dialog
      size="wide"
      class="folder-picker"
      title={tr(title ?? (files ? 'projects.pickerFileTitle' : 'projects.pickerTitle'))}
      closeLabel={tr('projects.closeDialog')}
      onClose={onClose}
      restoreFocus={false}
      actions={<>
        <Button type="button" onClick={onClose}>{tr('common.cancel')}</Button>
        <Button ref={choose} variant="primary" class="picker-choose" type="button" disabled={!view || busy || (files && !file)} onClick={() => { if (!view) return; if (files) { if (file) onPick(file); } else onPick(view.path); }}>{tr(files ? 'projects.pickerChooseFile' : 'projects.pickerChoose')}</Button>
      </>}
    >
      <div ref={box} class="ds-dialog-content" aria-busy={busy}>
        {notice && <p class="banner picker-start" role="status">{tr(notice)}</p>}
        {view && (
          <nav class="picker-crumbs" aria-label={tr('projects.pickerPath')}>
            {crumbs(view.path).map((c, i, all) => (
              <Fragment key={c.path}>
                {c.sep && <span class="picker-sep" aria-hidden="true">{c.sep}</span>}
                {i === all.length - 1
                  ? <span class="picker-crumb here" aria-current="location">{c.name}</span>
                  : <Button variant="link" class="picker-crumb" type="button" onClick={() => void open(c.path)}>{c.name}</Button>}
              </Fragment>
            ))}
          </nav>
        )}
        <div class="picker-tools">
          <Button class="picker-up" type="button" disabled={!view?.parent || busy} onClick={() => view?.parent && void open(view.parent)}><DesignIcon name="chevron-up" size={14} />{tr('projects.pickerUp')}</Button>
          {view?.isProject && <StatusBadge tone="accent" class="picker-mark is-project">{tr('projects.pickerProject')}</StatusBadge>}
          <label class="picker-hidden">
            <Checkbox checked={hidden} onChange={(e) => {
              const on = (e.target as HTMLInputElement).checked;
              setHidden(on);
              // The focus stays on the box; if the reload fails, the box goes back as it was.
              void open(view?.path ?? null, { hidden: on, focus: false, keep: true, undo: () => setHidden(!on) });
            }} />
            {tr('projects.pickerHidden')}
          </label>
        </div>
        <div class="picker-list" role="list" aria-label={tr(files ? 'projects.pickerListFiles' : 'projects.pickerFolders')}>
          {view?.unreadable && <p class="picker-note" role="status">{tr(view.reason === 'mac-privacy' ? 'projects.pickerUnreadableMac' : 'projects.pickerUnreadable')}</p>}
          {view && !view.unreadable && !view.entries.length && <p class="picker-note meta">{tr(files ? 'projects.pickerEmptyFile' : 'projects.pickerEmpty')}</p>}
          {!view && busy && <p class="picker-note meta">{tr('projects.pickerLoading')}</p>}
          {view?.entries.filter((e) => e.kind !== 'file' || !accept?.length || accept.includes(`.${e.name.split('.').pop()?.toLowerCase() ?? ''}`)).map((e) => (
            <div key={e.path} role="listitem">
              {e.kind === 'file' && !files
                ? (
                  <span class="picker-row is-seen">
                    <DesignIcon name="paperclip" size={16} />
                    <span class="picker-name">{e.name}</span>
                  </span>
                )
                : e.kind === 'file'
                ? (
                  <button type="button" class={`picker-row ${file === e.path ? 'is-picked' : ''}`.trim()} disabled={busy} aria-pressed={file === e.path} onClick={() => setFile(e.path)}>
                    <DesignIcon name="paperclip" size={16} />
                    <span class="picker-name">{e.name}</span>
                    {file === e.path && <StatusBadge tone="accent" class="picker-mark is-project">{tr('projects.pickerChosen')}</StatusBadge>}
                  </button>
                )
                : (
                  <button type="button" class="picker-row" disabled={busy} onClick={() => void open(e.path)}>
                    <DesignIcon name="folder" size={16} />
                    <span class="picker-name">{e.name}</span>
                    {mark(e.isProject, 'projects.pickerProject', 'accent', 'is-project')}
                    {mark(e.isRepo, 'projects.pickerRepo', 'neutral', 'is-repo')}
                    {mark(!!e.link, 'projects.pickerLink', 'neutral', 'is-link')}
                    <DesignIcon name="chevron-right" size={14} class="picker-go" />
                  </button>
                )}
            </div>
          ))}
          {/* Folders come first: cut after a file, every folder is listed and what is left out are files. */}
          {view?.truncated && <p class="picker-note meta">{tr(view.entries.at(-1)?.kind === 'file' ? 'projects.pickerTruncatedFiles' : 'projects.pickerTruncated')}</p>}
          {seeFiles && !files && view?.entries.some((e) => e.kind === 'file') && <p class="picker-note meta">{tr('projects.pickerFilesSeen')}</p>}
        </div>
        <form class="picker-paste" onSubmit={go}>
          <Field class="picker-paste-control" label={tr('projects.pickerGoLabel')} error={err === 'projects.badFolder' || err === 'projects.forbidden' ? tr(err) : undefined}>
            <Input placeholder={tr('projects.addPath')} value={typed} onInput={(e) => setTyped((e.target as HTMLInputElement).value)} />
          </Field>
          <Button type="submit" disabled={!typed.trim() || busy}>{tr('projects.pickerGo')}</Button>
        </form>
        {err && err !== 'projects.badFolder' && err !== 'projects.forbidden' && <p class="error" role="alert">{tr(err)}</p>}
      </div>
    </Dialog>
  );
}
