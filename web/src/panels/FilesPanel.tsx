import { h, render, type VNode } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { t, go, openFile, appState, type FileRequest } from '../store.ts';
import { saveUiPrefs } from '../ui-prefs.ts';
import { api, ApiError, type FileOpened } from '../api.ts';
import { piecesNotes, pageWithPieces } from '../copy-pieces.ts';
import { bundleKindOf } from '../../../src/shared/doc-assets.ts';
import { dropNotice, hideToast, showNotice, showToast } from '../toast.ts';
import { fileFailed } from '../fail-text.ts';
import { FileIcon } from '../components/FileIcon.tsx';
import { Menu, MenuItems, type MenuEntry } from '../components/Menu.tsx';
import { resolveDocImage, splitPath, shortDir, tidyPath } from '../file-paths.ts';
import { looksLikeHtml } from '../lib/formats/page.ts';
import { AS_LABEL, firstMode, isOldOffice, officeOf, printableAs, renderedAs } from '../file-views.ts';
import { PRINT_LINES, printDocument, waitForPictures } from '../print.ts';
import { pageTitle } from '../page-title.ts';
import type { PrintFill } from './OfficeView.tsx';
import { askConfirm } from '../confirm.ts';
import { merge3 } from '../file-merge.ts';
import { keepForUndo, openedAfterRejoin, originalOf, type ClashAt, type MergeNow } from '../lib/merge-undo.ts';
import { ArchiveView, CalendarView, ContactsView, MailView, MediaView, PageFrame, PRINT_ROWS, TableView, countLabel, mediaKindOf, saveAs, tableRows } from './FileViews.tsx';
import { ImageChanges } from './ImageChanges.tsx';
import { JsonTree, XmlTree } from './TreeViews.tsx';
import { FileHistory } from './HistoryPanel.tsx';
import { FilesTree, deniedText, isDenied, marksOf, type Marks } from './files/FilesTree.tsx';
import { useUpload } from './files/upload.tsx';
import { isOn } from '../modules.ts';
import { useExpandedView } from '../expanded-view.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { loadTabs, saveTabs, tabsScope, withTab, withoutTab, nextTab, type TabsScope } from '../lib/file-tabs.ts';
import type { EditorSpot } from '../lib/goto-line.ts';
import { FileTabs } from './FileTabs.tsx';
import { ProjectSearch } from './ProjectSearch.tsx';
import { downloadAs, exportChoices } from '../export.ts';
import { Button, EmptyNotice, IconButton, Input, PaperSheet, ReadingBody, type ActionMenuItem } from '../design/primitives.tsx';
import { DocumentBar, type BarAction } from '../components/DocumentBar.tsx';
import { SHAPE } from '../../../src/shared/office/formats.ts';

type Opened = FileOpened;
/**
 * «Juntar» or «Ver su versión» open: their version on disk, and what the editor starts with (the
 * merge, or your draft as it is). `clashes`: lines of `start` where both changed the same lines.
 * Brought back by Deshacer after «Quedarme con la suya»: `opened`, `count` and
 * `original`, as `MergeKept` in `lib/merge-undo.ts` says.
 */
type Merging = { how: 'merge' | 'compare'; theirs: Opened; start: string; clashes: ClashAt[]; theirsIn: number; opened?: string; count?: number; original?: string };
const ENCODING_NAME: Record<FileOpened['encoding'], string> = { 'utf-8': 'UTF-8', 'windows-1252': 'Windows-1252', 'utf-16le': 'UTF-16', 'utf-16be': 'UTF-16 BE' };
const extOf = (path: string) => (/\.[^./]+$/.exec(path)?.[0] ?? '').toLowerCase();
type Mode = 'file' | 'changes' | 'doc' | 'view';
/** The page in dark colours, chosen or from the system. */
const darkPage = () => document.documentElement.dataset.theme === 'dark' || (document.documentElement.dataset.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
/**
 * A tab in the background: the file as it was opened, your draft, where the editor
 * stood, its view (Fichero, Cambios, Documento) and what it was in the middle of (the conflict
 * notice, the merge view as you left it). In memory only, never stored.
 */
interface Kept { file: Opened; draft: string | null; mode: Mode; spot?: EditorSpot; conflict: boolean; merging: Merging | null; epubAsZip: boolean; taken: { path: string; etag: string } | null }
/** Each page of Ficheros keeps its tabs' drafts while the page lives: going to the chat and back loses nothing. */
const kepts = new Map<TabsScope, Map<string, Kept>>();
/** Pages whose session or project was deleted: their kept text goes, and a panel leaving must not keep it again. */
const forgotten = new Set<TabsScope>();
/** Lets go of every tab's draft held in memory (a test starting afresh). */
export const forgetKeptTabs = () => kepts.clear();
/** Lets go of one page's tabs' text (its session or project was deleted). */
export const forgetKeptTabsFor = (kind: 'session' | 'project' | 'outside', id: string) => {
  const scope = tabsScope(kind, id);
  forgotten.add(scope);
  kepts.delete(scope);
};
/** Requests to open a file already acted on: coming back to Ficheros later opens the tab you left, not that one again. */
const handled = new WeakSet<FileRequest>();
const baseName = (p: string) => p.split('/').pop() ?? p;
/** A new file refused because one took its name meanwhile: a conflict, not a failure. */
const isTaken = (e: unknown) => e instanceof ApiError && e.status === 409 && e.message === 'exists';
/** ⌘⇧F (Ctrl+Mayús+F outside the Mac): «Buscar en el proyecto». */
const isSearchKey = (e: KeyboardEvent) => (navigator.platform.startsWith('Mac') ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && e.shiftKey && !e.altKey && e.code === 'KeyF';
/**
 * The panels that answer ⌘⇧F, the last one mounted on top: one listener for the whole page, so two
 * panels on screen never both open their search. Returns the way out.
 */
const searchKeyTakers: (() => void)[] = [];
let searchKeyListening = false;
function onSearchKey(take: () => void): () => void {
  if (!searchKeyListening) {
    searchKeyListening = true;
    window.addEventListener('keydown', (e) => {
      const top = searchKeyTakers.at(-1);
      if (!top || !isSearchKey(e)) return;
      e.preventDefault();
      top();
    });
  }
  searchKeyTakers.push(take);
  return () => { const i = searchKeyTakers.lastIndexOf(take); if (i >= 0) searchKeyTakers.splice(i, 1); };
}
/** A tab in the background with something not saved: a draft, or a merge view changed since it opened. */
const unsavedIn = (k: Kept | undefined) => !!k && ((k.draft !== null && k.draft !== k.file.text) || (!!k.merging && k.merging.start !== (k.merging.opened ?? k.merging.start)));
/**
 * Alt+W closes the open tab; Alt+, and Alt+. go to the one before and after. ⌘W, Ctrl+W, Ctrl+Tab
 * and ⌘⌥←/→ belong to the browser, which never hands them to the page.
 */
const TAB_KEYS: Record<string, 'close' | -1 | 1> = { KeyW: 'close', Comma: -1, Period: 1 };

/** A unified diff from git, as the mockup's lines: numbers, then +, − or context. */
function GitDiff({ text }: { text: string }) {
  const out: { n: string; kind: 'add' | 'del' | 'ctx'; t: string }[] = [];
  let a = 0; let b = 0;
  for (const line of text.split('\n')) {
    const h = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (h) { a = Number(h[1]); b = Number(h[2]); continue; }
    if (/^(diff |index |--- |\+\+\+ |new file|deleted file|similarity|rename |old mode|new mode|\\ No newline)/.test(line) || (!a && !b)) continue;
    if (line.startsWith('+')) out.push({ n: String(b++), kind: 'add', t: line.slice(1) });
    else if (line.startsWith('-')) out.push({ n: String(a++), kind: 'del', t: line.slice(1) });
    else { out.push({ n: String(b), kind: 'ctx', t: line.slice(1) }); a++; b++; }
  }
  return (
    <div class="diff-lines file-diff mono">
      {out.map((l, i) => <span key={i} class={`dl ${l.kind}`}><span class="ln">{l.n.padStart(3, ' ')} {l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' '}</span>  {l.t}</span>)}
    </div>
  );
}

/** A new file is all additions; a chat change, its old lines then its new ones. */
function LinesDiff({ before, after }: { before: string; after: string }) {
  return (
    <div class="diff-lines file-diff mono">
      {before && before.split('\n').map((l, i) => <span key={`-${i}`} class="dl del"><span class="ln">  - </span> {l}</span>)}
      {after.split('\n').map((l, i) => <span key={`+${i}`} class="dl add"><span class="ln">{String(i + 1).padStart(3, ' ')} +</span>  {l}</span>)}
    </div>
  );
}

/**
 * What the file on screen offers when another bar carries its actions (`embedded`: the reader of
 * Entregables). `views`: the ways to show it (its text, as a document, as a picture…), the one on
 * screen `on`; `exports`: «Descargar como Word / Excel», true once saved.
 */
export interface FileViewActions {
  canPrint: boolean;
  /** `back`: where focus returns when the print dialog closes. */
  print(back?: HTMLElement | null): void;
  views: { id: string; label: string; on: boolean; pick(): void }[];
  exports: { label: string; aria: string; run(): Promise<boolean> }[];
  /** «Ampliar»: the file on the whole window, with its own way back. */
  expand: (() => void) | null;
  /** «Abrir en su aplicación», on Battuta's own computer. */
  openHere: (() => void) | null;
}

/**
 * Ficheros (spec 6): tree with the marks of what changed, the file or its changes, markdown as a
 * document, editing text by hand and the conflict notice when the session changes a file you have
 * open. Changes for the session are asked in its chat. Read only where the session cannot be
 * written to.
 */
export function FilesPanel({ kind, id, writable, roReason, sessionName, place, single, bundleOf, embedded, sheetExpand = true }: {
  kind: string; id: string; writable: boolean; roReason: Key | null; sessionName?: string; /** «main» or the worktree, for the search box. */ place?: string;
  /**
   * One file at a time, from outside (the viewer of Entregables): no tree and no tabs of the
   * folder, nothing remembered in this browser, and the file named `name` wherever its name shows or
   * it is saved (a kept copy's own name is Battuta's, never shown).
   */
  single?: { name: string };
  /**
   * A copy of Entregables shown here (its row's id, or a link's copy's): its document's pictures and
   * style sheets come from the pieces kept with it, never from the folder (spec 6), and what it could
   * not keep is said.
   */
  bundleOf?: string;
  /**
   * Inside a bar of its own (with `single`): no bar here, no read-only notice and no «Guardar»;
   * what the file offers goes to `onActions` (again whenever it changes, `null` once gone), and a
   * document is read on a sheet.
   */
  embedded?: { onActions: (a: FileViewActions | null) => void };
  /** False where the place around already enlarges a document on a sheet (the session's «Ampliar 100%»): no «Ampliar» of its own there. */
  sheetExpand?: boolean;
}) {
  const tr = t.value;
  const [file, setFile] = useState<Opened | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('file');
  /** The open tabs, in order; the one on screen is `file` (or `gone`). */
  const scope = tabsScope(kind, id);
  const [tabs, setTabs] = useState<string[]>(() => (single ? [] : loadTabs(scope).paths));
  const kept = useRef<Map<string, Kept>>(kepts.get(scope) ?? new Map());
  // A page that comes back (a session restored from the trash) begins afresh.
  useEffect(() => { forgotten.delete(scope); kepts.set(scope, kept.current); }, [scope]);
  if (!forgotten.has(scope)) kepts.set(scope, kept.current);
  // «Ver ocultos e ignorados» (spec 6): the person's, remembered in ui.json for every folder; off by default.
  const showHidden = appState.value?.ui.files?.showHidden === true;
  const setShowHidden = (on: boolean) => saveUiPrefs({ files: { showHidden: on } });
  /** The panel's folder is the person's home or above it: said at the top, its dots hidden. */
  const [homeProject, setHomeProject] = useState(false);
  useEffect(() => { setHomeProject(false); }, [kind, id]);
  /** The left column: the tree, or «Buscar en el proyecto»; `searchFocus` grows to focus its field. */
  const [searching, setSearching] = useState(false);
  const [searchFocus, setSearchFocus] = useState(0);
  // «Ampliar» hides the left column: the shortcut brings it back with the search.
  useEffect(() => (single ? undefined : onSearchKey(() => { setExpanded(false); setSearching(true); setSearchFocus((n) => n + 1); })), []);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<string[] | null>(null);
  const [marks, setMarks] = useState<Marks>(new Map());
  /** Whether the folder is a git repository: without one there are no marks and no legend. */
  const [repo, setRepo] = useState<boolean | null>(null);
  /** The tree has nothing to list (empty, only things never shown, or a listing that failed): the right side does not ask for a file. */
  const [noFiles, setNoFiles] = useState(false);
  const [gitDiff, setGitDiff] = useState<string | null>(null);
  const [menu, setMenu] = useState<'tree' | 'file' | null>(null);
  const [expanded, setExpanded] = useState(false);
  /** Historial: the file whose versions are listed in place of its view. */
  const [historyOf, setHistoryOf] = useState<string | null>(null);
  /** A picture gone from disk that the last commit still has: shown in its «Cambios». */
  const [gone, setGone] = useState<{ path: string; head: Blob } | null>(null);
  /** The Office view, loaded the first time one opens; an epub can also be listed as a ZIP. */
  const [officeMod, setOfficeMod] = useState<typeof import('./OfficeView.tsx') | null>(null);
  /** A Word, ODT or RTF document read by the Office reader, ready for «Imprimir» whole. */
  const [officePrint, setOfficePrint] = useState<{ fill: PrintFill } | null>(null);
  const [epubAsZip, setEpubAsZip] = useState(false);
  useEffect(() => {
    if (!query.trim()) { setFound(null); return; }
    const ac = new AbortController();
    const timer = setTimeout(() => void api.panel.find(kind, id, query, ac.signal, showHidden).then(setFound, () => {}), 200);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [query, kind, id, showHidden]);
  const [conflict, setConflict] = useState(false);
  /** The file of the tab on screen is no longer on disk; its tab kept what you had not saved. */
  const [goneFromDisk, setGoneFromDisk] = useState(false);
  const [merging, setMerging] = useState<Merging | null>(null);
  /** Differences still to decide in the merge view. */
  const [left, setLeft] = useState(0);
  /** The version «Reemplazar» did not put in: the file changed after it was opened. */
  const [replaceClash, setReplaceClash] = useState<File | null>(null);
  /**
   * The version you took: as opened, reloaded by you or downloaded. A reload by itself does not
   * move it, so «Reemplazar» after editing a download never pisa what a session wrote meanwhile.
   */
  const taken = useRef<{ path: string; etag: string } | null>(null);
  /** The Deshacer of «Quedarme con la suya»: gone when another file opens. */
  const undoToast = useRef<number | null>(null);
  // The panel goes: a «recargado» still waiting is about a file no longer on screen.
  useEffect(() => () => dropNotice(), []);
  const [refresh, setRefresh] = useState(0);
  const upload = useUpload(kind, id, () => setRefresh((n) => n + 1));
  // What git says changed: the marks of the tree, refreshed while the panel is open. A folder that
  // is not a repository answers 409 `not-a-repo`: then no marks and no legend.
  useEffect(() => {
    // One file from outside: no tree to mark.
    if (single) return;
    let live = true;
    const load = () => {
      if (document.hidden) return;
      void api.panel.status(kind, id).then(
        (s) => { if (live) { setMarks(marksOf(s.files)); setRepo(true); } },
        (e: unknown) => { if (live && e instanceof ApiError && e.status === 409) { setMarks(new Map()); setRepo(false); } },
      );
    };
    load();
    const timer = setInterval(load, 5000);
    return () => { live = false; clearInterval(timer); };
  }, [kind, id, refresh]);
  const [docHtml, setDocHtml] = useState('');
  const docRef = useRef<HTMLElement>(null);
  // Diagrams are drawn once the document is in the page.
  useEffect(() => {
    if (mode !== 'doc' || !docHtml || !docRef.current) return;
    void import('../lib/markdown.ts').then((m) => m.renderDiagrams(docRef.current!, darkPage())).catch(() => {});
  }, [docHtml, mode]);
  // The document's images, from its own folder and with the session (shown from a blob:, as the
  // viewer does). What is not a file of the folder becomes its text: another site's image would be
  // blocked by the page's policy anyway.
  useEffect(() => {
    const root = docRef.current;
    if (mode !== 'doc' || !docHtml || !root || !file) return;
    const ac = new AbortController();
    const made: string[] = [];
    const replace = (img: HTMLImageElement, text: string, href?: string) => {
      const el = document.createElement(href ? 'a' : 'span');
      el.className = 'doc-img-missing meta';
      el.textContent = text;
      if (href && el instanceof HTMLAnchorElement) { el.href = href; el.target = '_blank'; el.rel = 'noopener noreferrer'; }
      img.replaceWith(el);
    };
    for (const img of root.querySelectorAll<HTMLImageElement>('img[data-battuta-src]')) {
      const src = img.dataset.battutaSrc ?? '';
      // A copy: from the pieces kept with it, by the path its document writes.
      if (bundleOf && !/^[a-z][a-z0-9+.-]*:|^\/\//i.test(src.trim())) {
        void api.deliverableAsset(bundleOf, src, ac.signal).then((blob) => {
          const url = URL.createObjectURL(blob);
          made.push(url);
          img.src = url;
        }, () => { if (!ac.signal.aborted) replace(img, tr('files.imageMissing', { name: img.alt || src })); });
        continue;
      }
      const rel = resolveDocImage(file.path, src);
      if (!rel) {
        const web = /^https?:\/\//i.test(src.trim());
        replace(img, tr(web ? 'files.imageOtherSite' : 'files.imageMissing', { name: img.alt || src }), web ? src.trim() : undefined);
        continue;
      }
      void api.panel.view(kind, id, rel, ac.signal).then((blob) => {
        const url = URL.createObjectURL(blob);
        made.push(url);
        img.src = url;
      }, () => { if (!ac.signal.aborted) replace(img, tr('files.imageMissing', { name: rel })); });
    }
    return () => { ac.abort(); for (const u of made) URL.revokeObjectURL(u); };
  }, [docHtml, mode, kind, id, file?.path, bundleOf]);
  // A copy's page with its pieces inside, and what the copy lacks, said (spec 6).
  const [pageHtml, setPageHtml] = useState<string | null>(null);
  const [lacking, setLacking] = useState('');
  const [downloadNote, setDownloadNote] = useState('');
  useEffect(() => {
    setPageHtml(null);
    setLacking('');
    setDownloadNote('');
    if (!bundleOf || !file || file.text === null) return;
    let live = true;
    const text = file.text;
    void piecesNotes(bundleOf, file.path, text).then((m) => { if (live) { setLacking(m.lacking); setDownloadNote(m.download); } });
    if (bundleKindOf(file.path) === 'html') void pageWithPieces(bundleOf, text).then((x) => { if (live) setPageHtml(x); }, () => {});
    return () => { live = false; };
  }, [bundleOf, file?.path, file?.text]);
  /**
   * A file read, known by the path it was asked with: that is its tab (the server can answer with
   * another spelling of it, as from a folder reached through a link).
   */
  const readAs = async (path: string): Promise<Opened> => { const f = await api.panel.read(kind, id, path); return f.path === path ? f : { ...f, path }; };
  const box = useRef<HTMLDivElement>(null);
  const editor = useRef<{ setText: (t: string) => void; goTo: (line: number, col?: number) => void; spot: () => EditorSpot; destroy: () => void } | null>(null);
  /** A request for this page of Ficheros: one for another page (on its way there) is not this one's. */
  const forHere = (r: FileRequest | null): r is FileRequest => !!r && (!r.to || r.to === scope);
  const asked = forHere(openFile.value) ? openFile.value : null;
  const change = asked?.path === file?.path ? asked?.change : undefined;
  // The editor keeps the latest save, not the one of the render that created it.
  const saveRef = useRef<() => void>(() => {});
  /** Where the next editor opens: a line asked for (from the chat), or where it stood when you left its tab. */
  const nextAt = useRef<{ line: number; col?: number } | undefined>(undefined);
  const nextSpot = useRef<EditorSpot | undefined>(undefined);
  /** What is on screen as of now, for what runs after a wait (a read) or from a key. */
  const cur = useRef({ file, draft, mode, conflict, merging, epubAsZip, gone });
  cur.current = { file, draft, mode, conflict, merging, epubAsZip, gone };
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  /** Counts the opens: only the last one asked for is put on screen when its read comes back. */
  const opening = useRef(0);
  /** Whether a file was asked for when the panel came: then that one opens, not the tab left open last time. */
  const askedAtStart = useRef(forHere(openFile.value) && !handled.has(openFile.value));
  /** The one on screen goes to its tab, as it is. */
  const stash = () => {
    if (forgotten.has(scope)) return;
    const c = cur.current;
    if (!c.file) return;
    kept.current.set(c.file.path, {
      file: c.file, draft: c.draft, mode: c.mode, conflict: c.conflict, epubAsZip: c.epubAsZip, taken: taken.current,
      ...(editor.current ? { spot: editor.current.spot() } : {}),
      merging: c.merging ? keepForUndo(c.merging, mergeView.current?.now() ?? null) : null,
    });
  };
  // Leaving the page (the chat, another session): the tab on screen keeps its draft too.
  useEffect(() => () => stash(), []);

  /**
   * Opens `path` in a tab, or goes to its tab. `at`: a line to go to. `how`: «ask» (the
   * tree, the chat, a link: says why when it cannot), «tab» (its tab, or a key: a file gone since
   * closes its tab and says so) or «restore» (coming back: a file gone since goes quietly).
   * `fresh`: read again what is on screen (after «Reemplazar»); `leave`: what is on screen is not kept.
   * Gives `false` only when coming back to a file gone since (its tab went quietly): its neighbour opens instead.
   */
  const open = async (raw: string, o: { at?: { line: number; col?: number }; how?: 'ask' | 'tab' | 'restore'; fresh?: boolean; leave?: boolean } = {}): Promise<false | void> => {
    const c = cur.current;
    const how = o.how ?? 'ask';
    // One spelling per file, so it never gets two tabs (`./a.ts`, `src//a.ts`); never above the folder.
    const path = tidyPath(raw);
    if (path === null) { showToast(tr('files.failed', { detail: 'outside' })); return; }
    if (c.file?.path === path && !o.fresh) {
      setTabs((t) => withTab(t, path, path));
      if (o.at && c.file.text !== null && !c.merging) {
        // Already open: to its line, in its text.
        if (c.mode === 'file' && editor.current) editor.current.goTo(o.at.line, o.at.col);
        else { nextAt.current = o.at; setMode('file'); }
      }
      return;
    }
    const n = ++opening.current;
    let f: Opened;
    try {
      f = await readAs(path);
    } catch (e) {
      if (n !== opening.current) return;
      const missing = e instanceof ApiError && e.status === 404;
      // Gone, but its tab has text you have not saved: it opens as you left it, so it is not lost.
      const held = kept.current.get(path);
      if (missing && unsavedIn(held)) return void putOnScreen(path, held!.file, o, c, true);
      // A picture deleted from disk (from Control de versiones, the search): its last commit, if git has it.
      const head = missing && mediaKindOf(path) === 'image' && isOn('vcs') ? await api.panel.headView(kind, id, path).catch(() => null) : null;
      if (n !== opening.current) return;
      if (head) {
        if (!o.leave) stash();
        if (c.file?.path !== path) { dropNotice(); hideToast(undoToast.current); }
        setFile(null);
        setDraft(null);
        setConflict(false);
        setMerging(null);
        setReplaceClash(null);
        setGoneFromDisk(false);
        setGone({ path, head });
        setTabs((t) => withTab(t, path, c.file?.path ?? c.gone?.path ?? null, (p) => unsavedIn(kept.current.get(p))));
        return;
      }
      // Gone since it was opened: its tab goes, quietly when coming back.
      if (missing) { kept.current.delete(path); setTabs((t) => t.filter((p) => p !== path)); }
      if (missing && how === 'restore') return false;
      showToast(missing && how === 'tab' ? tr('files.tabGone', { name: baseName(path) }) : isDenied(e) ? deniedText() : tr('files.failed', { detail: e instanceof ApiError ? e.message : '' }));
      return;
    }
    if (n !== opening.current) return;
    putOnScreen(path, f, o, c);
  };
  /** `f`, just read, on screen in its tab, with what its tab kept if it was in the background. */
  const putOnScreen = (path: string, f: Opened, o: { at?: { line: number; col?: number }; leave?: boolean }, c: typeof cur.current, goneFromDisk = false) => {
    const leaving = c.file?.path ?? c.gone?.path ?? null;
    setGoneFromDisk(goneFromDisk);
    if (!o.leave && leaving !== path) stash();
    const saved = leaving === path ? undefined : kept.current.get(path);
    kept.current.delete(path);
    // Another file: its waiting «recargado» and its Deshacer are not about what is on screen now.
    if (leaving !== path) { dropNotice(); hideToast(undoToast.current); }
    // A tab with something unsaved comes back on the version it was made against; if the file changed
    // meanwhile, with the notice (as when the session changes it under you).
    const held = !!saved && (unsavedIn(saved) || saved.conflict || !!saved.merging);
    const base = held ? saved.file : f;
    setFile(base);
    setGone(null);
    taken.current = saved?.taken ?? { path, etag: f.etag };
    setDraft(held ? saved.draft : null);
    setConflict(held && (saved.conflict || f.etag !== saved.file.etag));
    setMerging(held ? saved.merging : null);
    setReplaceClash(null);
    setEpubAsZip(saved?.epubAsZip ?? false);
    const request = forHere(openFile.value) && openFile.value.path === path ? openFile.value : null;
    setMode(o.at && base.text !== null ? 'file' : saved ? saved.mode : firstMode(base, request?.change, marks.get(path)));
    nextAt.current = o.at;
    nextSpot.current = o.at ? undefined : saved?.spot;
    setTabs((t) => withTab(t, path, leaving, (p) => unsavedIn(kept.current.get(p))));
  };
  // A file asked for from elsewhere (the chat, ⌘P, Control de versiones…): its tab, at its line.
  useEffect(() => {
    const r = openFile.value;
    if (!forHere(r) || handled.has(r)) return;
    handled.add(r);
    void open(r.path, r.line ? { at: { line: r.line, ...(r.col ? { col: r.col } : {}) } } : {});
  }, [openFile.value, kind, id]);
  // Coming back: the tab that was open; files gone since lose their tab quietly.
  // The one that was open first (its own read says if it is gone); then the rest, never one with
  // something unsaved nor the one on screen. A path the server refuses (400, 403 that is not «sin
  // permiso») goes too: it will never open.
  useEffect(() => {
    if (single) return;
    const mem = loadTabs(scope);
    void (async () => {
      if (mem.active && !askedAtStart.current) {
        // The one that was open is gone (and had nothing unsaved): its neighbour opens instead, as
        // when a tab is closed, so the panel never comes back empty with tabs left.
        let left = mem;
        while (left.active && (await open(left.active, { how: 'restore' })) === false) left = withoutTab(left.paths, left.active, left.active);
      }
      // One request for the rest, not one per tab: a server far away notices the difference.
      const rest = mem.paths.filter((p) => p !== mem.active);
      if (rest.length) {
        const gone = await api.panel.metaMany(kind, id, rest).catch((): string[] => []);
        for (const p of gone) {
          if (unsavedIn(kept.current.get(p)) || cur.current.file?.path === p || cur.current.gone?.path === p) continue;
          kept.current.delete(p);
          setTabs((t) => t.filter((x) => x !== p));
        }
      }
    })();
  }, []);
  // Nothing asked for and no tabs: the first file that changed opens (mockup), so the panel never starts empty.
  useEffect(() => {
    if (file || gone || tabs.length || opening.current || !marks.size) return;
    const first = [...marks].find(([, m]) => m !== 'D')?.[0];
    if (first && !first.endsWith('/')) void open(first);
  }, [marks.size]);
  const active = file?.path ?? gone?.path ?? null;
  // Remembered in this browser: the paths and the open one, nothing else (spec 6).
  // Not while the one to show is still being read: the open one remembered stays the one it was.
  useEffect(() => { if (!single && (active || !tabs.length)) saveTabs(scope, { paths: tabs, active }); }, [tabs, active]);
  /** Whether a tab has something not saved: the one on screen by what it shows, the rest by what they keep. */
  const unsaved = (path: string) => (path === file?.path ? (draft !== null && draft !== file.text) || mergeEdited() : unsavedIn(kept.current.get(path)));
  /** Closes a tab; with something unsaved, it asks first. */
  const closeTab = (path: string) => {
    if (!unsaved(path)) { dropTab(path); return; }
    askConfirm({ title: tr('files.closeUnsavedTitle', { name: baseName(path) }), body: tr('files.closeUnsavedBody'), action: tr('files.closeUnsaved'), danger: true, onYes: () => dropTab(path) });
  };
  /** The tab goes, whatever it had; the one on screen leaves its place to its neighbour, or to nothing. */
  const dropTab = (path: string) => {
    kept.current.delete(path);
    const c = cur.current;
    const shown = c.file?.path ?? c.gone?.path ?? null;
    const next = withoutTab(tabsRef.current, path, shown).active;
    setTabs((t) => withoutTab(t, path, shown).paths);
    if (path !== shown) return;
    opening.current++;
    dropNotice();
    hideToast(undoToast.current);
    setFile(null);
    setGone(null);
    setDraft(null);
    setConflict(false);
    setMerging(null);
    setReplaceClash(null);
    setGoneFromDisk(false);
    cur.current = { ...c, file: null, gone: null, draft: null, merging: null, conflict: false };
    if (next) void open(next, { how: 'tab', leave: true });
  };
  /**
   * Alt+W, Alt+, and Alt+. anywhere in the panel but where they would type a character: in
   * the editor and the text fields, Alt+, and Alt+. never
   * act («…» on a Spanish Mac), and Alt+W only where it types nothing (Windows and Linux say «w»; a
   * Mac types «∑», which stays: there you leave the editor first with Esc, then Tab).
   */
  const onPanelKey = (e: KeyboardEvent) => {
    if (!e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const what = TAB_KEYS[e.code];
    if (!what) return;
    const typing = e.target instanceof Element && !!e.target.closest('.cm-content, input, textarea, [contenteditable="true"]');
    if (typing && (what !== 'close' || e.key.toLowerCase() !== 'w')) return;
    e.preventDefault();
    const at = cur.current.file?.path ?? cur.current.gone?.path ?? null;
    if (what === 'close') { if (at) closeTab(at); return; }
    const to = nextTab(tabsRef.current, at, what);
    if (to && to !== at) void open(to, { how: 'tab' });
  };
  // The changes of a file git knows about, when there is no change from the chat.
  useEffect(() => {
    setGitDiff(null);
    // A picture's changes are the two pictures (ImageChanges), never a text diff.
    if (!file || mode !== 'changes' || change || !marks.has(file.path) || file.preview) return;
    if (marks.get(file.path) === 'A') return;
    void api.panel.diff(kind, id, file.path, false).then((r) => setGitDiff(r.out), () => setGitDiff(''));
  }, [file?.path, file?.etag, mode, !!change]);

  // The editor, loaded only when used.
  useEffect(() => {
    if (!file || file.text === null || !box.current || mode !== 'file' || merging) return;
    let gone = false;
    const el = box.current;
    void import('../lib/editor.ts').then((m) => {
      if (gone) return;
      el.innerHTML = '';
      const at = nextAt.current;
      const spot = nextSpot.current;
      nextAt.current = undefined;
      nextSpot.current = undefined;
      editor.current = m.createEditor(el, file.path, draft ?? file.text ?? '', {
        readOnly: !writable, onChange: (v) => setDraft(v), onSave: () => saveRef.current(),
        ...(at ? { at } : {}), ...(spot ? { spot } : {}), phrases: { 'Go to line': tr('files.goToLine'), go: tr('files.goToLineGo'), close: tr('files.close') },
      });
    });
    return () => { gone = true; editor.current?.destroy(); editor.current = null; };
  }, [file?.path, file?.etag, mode, writable, !!merging]);

  // The merge view: one editor with your text and their version above each difference.
  const mergeBox = useRef<HTMLDivElement>(null);
  /** What the merge view shows now, from `onChange`: never read the whole text to ask if it changed. */
  const mergeNow = useRef<string | null>(null);
  const mergeView = useRef<{ text: () => string; left: () => number; now: () => MergeNow; destroy: () => void } | null>(null);
  const mergeSaveRef = useRef<() => void>(() => {});
  useEffect(() => { mergeNow.current = merging?.start ?? null; }, [merging]);
  useEffect(() => {
    if (!merging || !file || !mergeBox.current) return;
    let gone = false;
    const el = mergeBox.current;
    void import('../lib/editor.ts').then((m) => {
      if (gone) return;
      el.innerHTML = '';
      mergeView.current = m.createMerge(el, file.path, originalOf(merging), merging.start, {
        clashes: merging.clashes, labels: { keep: tr('files.keepThis'), take: tr('files.takeThis') },
        onChange: (text, n) => { mergeNow.current = text; setLeft(n); }, onSave: () => mergeSaveRef.current(),
      });
      setLeft(mergeView.current.left());
    });
    return () => { gone = true; mergeView.current?.destroy(); mergeView.current = null; };
  }, [merging]);

  useEffect(() => {
    if (mode !== 'doc' || !file?.text || renderedAs(file) !== 'markdown') { setDocHtml(''); return; }
    void import('../lib/markdown.ts').then((m) => setDocHtml(m.renderMarkdown(file.text ?? '')));
  }, [mode, file?.etag, file?.path]);

  // Refreshed by itself: a file that changes on disk reloads if you have not touched it, or warns.
  // Only its size and time are polled; the file is read again when they change.
  const seenMeta = useRef<string>('');
  // The draft as of now, read by the watch: typing must not restart it (and lose what it had seen).
  const draftRef = useRef(draft);
  draftRef.current = draft;
  useEffect(() => {
    if (!file) return;
    seenMeta.current = '';
    const timer = setInterval(async () => {
      if (document.hidden) return;
      const m = await api.panel.meta(kind, id, file.path).catch(() => null);
      if (!m) return;
      const key = `${m.size}:${m.mtimeMs}`;
      if (!seenMeta.current) { seenMeta.current = key; return; }
      if (key === seenMeta.current) return;
      seenMeta.current = key;
      const now = await readAs(file.path).catch(() => null);
      if (!now || now.etag === file.etag) return;
      const mine = draftRef.current;
      if (mine !== null && mine !== file.text) setConflict(true);
      // A notice nobody asked for: it waits behind a Deshacer on screen, never covers it.
      else { setFile(now); setDraft(null); showNotice(tr('files.reloaded')); }
    }, 3000);
    return () => clearInterval(timer);
  }, [file?.path, file?.etag]);

  /**
   * Files «Buscar en el proyecto» just replaced in: the one on screen catches up now,
   * as when a session changes it (with nothing typed, it reloads; with a draft, the conflict
   * notice, never overwritten). A tab in the background does the same when you go back to it.
   */
  const caughtUp = async (done: { path: string; etag: string }[]) => {
    setRefresh((n) => n + 1);
    const c = cur.current;
    const mine = c.file && done.find((d) => d.path === c.file!.path);
    if (!c.file || !mine || mine.etag === c.file.etag) return;
    const shown = c.file;
    const now = await readAs(shown.path).catch(() => null);
    if (!now || cur.current.file?.path !== shown.path) return;
    const d = cur.current.draft;
    if ((d !== null && d !== shown.text) || cur.current.merging) { setConflict(true); return; }
    setFile(now);
    taken.current = { path: now.path, etag: now.etag };
    setDraft(null);
  };
  const save = async () => {
    if (!file || draft === null) return;
    // Gone from disk while its tab waited: Guardar writes it again (only if nothing took its name).
    // Something took it meanwhile (409 `exists`): the conflict notice, with «Ver su versión» and «Juntar».
    const r = await api.panel.write(kind, id, file.path, draft, goneFromDisk ? null : file.etag).catch((e) => {
      if (isTaken(e)) { setGoneFromDisk(false); setConflict(true); } else showToast(saveFailed(e));
      return null;
    });
    if (!r) return;
    if ('conflict' in r) { setConflict(true); return; }
    setGoneFromDisk(false);
    setFile({ ...file, text: draft, etag: r.etag });
    taken.current = { path: file.path, etag: r.etag };
    setDraft(null);
    showToast(tr('files.saved'));
  };
  saveRef.current = () => void save();
  /** Why a save failed, in words: a character that does not fit the file's encoding, or the rest. */
  const saveFailed = (e: unknown) => (e instanceof ApiError && e.message === 'encoding' && file ? tr('files.encodingFailed', { encoding: ENCODING_NAME[file.encoding] })
    : e instanceof ApiError && e.message === 'damaged' ? tr('files.damaged') : tr('files.failed', { detail: e instanceof ApiError ? e.message : '' }));
  const keepMine = async () => {
    if (!file || draft === null) return;
    // Gone meanwhile: written again, only if nothing took its name since (no tag).
    let etag: string | null;
    try { etag = (await readAs(file.path)).etag; } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) { showToast(saveFailed(e)); return; }
      etag = null;
    }
    const r = await api.panel.write(kind, id, file.path, draft, etag).catch((e) => {
      // Back on disk between the look and the write: still a conflict, never overwritten.
      if (isTaken(e)) { setGoneFromDisk(false); setConflict(true); } else showToast(saveFailed(e));
      return null;
    });
    if (r && 'etag' in r) setGoneFromDisk(false);
    if (r && 'etag' in r) { setFile({ ...file, text: draft, etag: r.etag }); taken.current = { path: file.path, etag: r.etag }; setDraft(null); setConflict(false); showToast(tr('files.saved')); }
  };
  const reload = async (): Promise<Opened | null> => {
    if (!file) return null;
    const f = await readAs(file.path);
    setFile(f);
    taken.current = { path: f.path, etag: f.etag };
    setDraft(null);
    setConflict(false);
    setMerging(null);
    setGoneFromDisk(false);
    return f;
  };
  /**
   * «Juntar» (merge) and «Ver su versión» (compare), from the conflict notice. Your draft is never
   * dropped here: it stays in `draft` until you save, take theirs (with Deshacer) or open another file.
   */
  const startMerge = async (how: Merging['how']) => {
    if (!file || draft === null) return;
    const theirs = await readAs(file.path).catch(() => null);
    if (!theirs) { showToast(tr('files.failed', { detail: '' })); return; }
    // Their version may not be text any more, or too big to read here: say which.
    if (theirs.text === null) { showToast(tr(theirs.tooBig ? 'files.mergeTooBig' : 'files.mergeBinary', { name: sessionName ?? tr('files.theSession') })); return; }
    setMode('file');
    if (how === 'compare') { setMerging({ how, theirs, start: draft, clashes: [], theirsIn: 0 }); return; }
    const m = merge3(file.text ?? '', draft, theirs.text);
    setMerging({ how, theirs, start: m.text, clashes: m.clashes, theirsIn: m.theirsIn });
  };
  /** Guardar in the merge view: what you see, checked against their version. */
  const saveMerged = async () => {
    if (!file || !merging) return;
    const text = mergeView.current?.text() ?? merging.start;
    const r = await api.panel.write(kind, id, file.path, text, merging.theirs.etag).catch((e) => { showToast(saveFailed(e)); return null; });
    if (!r) return;
    if ('conflict' in r) {
      // Changed again meanwhile: what you have is merged with the new version, against the one you saw.
      const now = await readAs(file.path).catch(() => null);
      if (!now || now.text === null) { showToast(tr('files.failed', { detail: '' })); return; }
      const m = merge3(merging.theirs.text ?? '', text, now.text);
      // What the view first opened with stays the measure of «changed here»; the
      // header counts this merge, its clashes being the yellow now on screen.
      setMerging({ how: 'merge', theirs: now, start: m.text, clashes: m.clashes, theirsIn: m.theirsIn, opened: openedAfterRejoin(merging, text, m.text) });
      showToast(tr('files.mergeAgain', { name: sessionName ?? tr('files.theSession') }));
      return;
    }
    setFile({ ...merging.theirs, text, etag: r.etag });
    taken.current = { path: file.path, etag: r.etag };
    setDraft(null);
    setConflict(false);
    setMerging(null);
    showToast(tr('files.saved'));
  };
  mergeSaveRef.current = () => void saveMerged();
  /** Whether the merge view's text is no longer what it opened with: leaving it would lose that. */
  function mergeEdited(): boolean {
    return !!merging && !!mergeView.current && (mergeNow.current ?? merging.start) !== (merging.opened ?? merging.start);
  }
  /** «Juntar» from «Ver su versión»: merges your draft, so what you changed in the comparison asks first. */
  const mergeFromCompare = () => {
    if (!mergeEdited()) { void startMerge('merge'); return; }
    askConfirm({ title: tr('files.mergeFromCompareTitle'), body: tr('files.dropMergeBody'), action: tr('files.merge'), danger: true, onYes: () => void startMerge('merge') });
  };
  /** «Volver a lo mío»: your draft as it was; what you changed in the merge view asks first. */
  const backToMine = () => {
    if (!mergeEdited()) { setMerging(null); return; }
    askConfirm({ title: tr('files.dropMergeTitle'), body: tr('files.dropMergeBody'), action: tr('files.backToMine'), danger: true, onYes: () => setMerging(null) });
  };
  /**
   * «Quedarme con la suya»: their version in the editor. What you changed in the merge view asks
   * first, as «Volver a lo mío» does.
   */
  const takeTheirs = () => {
    if (!mergeEdited()) { takeTheirsNow(); return; }
    askConfirm({ title: tr('files.takeTheirsTitle'), body: tr('files.takeTheirsBody'), action: tr('files.takeTheirs'), danger: true, onYes: takeTheirsNow });
  };
  /**
   * Deshacer brings back your draft on the version you had opened, with the notice: a later Guardar
   * then meets the check on disk instead of overwriting theirs. And the merge view
   * as you left it, its text and the yellow still to decide.
   */
  const takeTheirsNow = () => {
    if (!file || !merging) return;
    const mine = draft;
    const before = file;
    const wasTaken = taken.current;
    // Its text, the yellow left and the «Lo mío» decisions.
    const was = keepForUndo(merging, mergeView.current?.now() ?? null);
    const theirs = merging.theirs;
    setFile(theirs);
    taken.current = { path: theirs.path, etag: theirs.etag };
    setDraft(null);
    setConflict(false);
    setMerging(null);
    undoToast.current = showToast(tr('files.tookTheirs'), () => {
      // Another file opened since: this one is not on screen to bring back.
      if (taken.current?.path !== theirs.path) return;
      // «Cambios» may have been pressed meanwhile: the merge view lives in the file view, as from «Juntar».
      setMode('file');
      setFile(before);
      taken.current = wasTaken;
      setDraft(mine);
      setConflict(true);
      setMerging(was);
    });
  };
  const create = async (folder: boolean) => {
    const name = prompt(tr('files.namePrompt'));
    if (!name) return;
    try {
      if (folder) await api.panel.mkdir(kind, id, name);
      else { await api.panel.write(kind, id, name, '', null); await open(name); }
      setRefresh((n) => n + 1);
    } catch (e) { showToast(tr('files.failed', { detail: e instanceof ApiError ? e.message : '' })); }
  };
  const rename = async () => {
    if (!file) return;
    const to = prompt(tr('files.namePrompt'), file.path);
    if (!to || to === file.path) return;
    const from = file.path;
    try {
      await api.panel.rename(kind, id, from, to);
      // Its tab takes the new name in its place, with what you had not saved.
      stash();
      const k = kept.current.get(from);
      kept.current.delete(from);
      const now = await readAs(to);
      if (k) kept.current.set(to, { ...k, file: { ...k.file, path: to, etag: now.etag }, taken: { path: to, etag: now.etag } });
      setTabs((t) => (t.includes(to) ? t.filter((p) => p !== from) : t.map((p) => (p === from ? to : p))));
      await open(to, { leave: true });
      setRefresh((n) => n + 1);
    } catch (e) { showToast(tr('files.failed', { detail: e instanceof ApiError ? e.message : '' })); }
  };
  const remove = async () => {
    if (!file) return;
    let rid: string;
    try { rid = (await api.panel.remove(kind, id, file.path)).id; } catch (e) { showToast(fileFailed(e)); return; }
    const path = file.path;
    // Its tab goes too, without asking: the file is in the trash, and Deshacer opens it again.
    dropTab(path);
    setRefresh((n) => n + 1);
    showToast(tr('files.deleted', { path }), async () => { await api.panel.restore(kind, id, rid); setRefresh((n) => n + 1); await open(path); });
  };
  // «Reemplazar…»: another version over the open file, checked against the tag it was opened
  // with; the previous one goes to Battuta's trash, with Deshacer. A clash says so and asks.
  const replaceInput = useRef<HTMLInputElement>(null);
  const replaceWith = (f: File) => {
    if (!file) return;
    const name = file.path.split('/').pop() ?? file.path;
    const otherType = extOf(f.name) !== extOf(file.path);
    const unsaved = draft !== null && draft !== file.text;
    const etag = taken.current?.path === file.path ? taken.current.etag : file.etag;
    if (!otherType && !unsaved) { void doReplace(f, etag); return; }
    askConfirm({
      title: tr('files.replaceTitle', { name, other: f.name }),
      body: [otherType ? tr('files.replaceOtherType', { ext: extOf(file.path) || '—', other: extOf(f.name) || '—' }) : '', unsaved ? tr('files.replaceUnsaved') : '', tr('files.replaceTrash')].filter(Boolean).join(' '),
      action: tr('files.replace'),
      onYes: () => doReplace(f, etag),
    });
  };
  const doReplace = async (f: File, etag: string) => {
    if (!file) return;
    const path = file.path;
    let r: Awaited<ReturnType<typeof api.panel.replace>>;
    try { r = await api.panel.replace(kind, id, path, f, etag); } catch (e) { showToast(fileFailed(e)); return; }
    if ('conflict' in r) { setReplaceClash(f); return; }
    const done = r;
    setReplaceClash(null);
    await open(path, { fresh: true });
    setRefresh((n) => n + 1);
    showToast(tr('files.replaced', { path }), async () => {
      // Only if it is still the version just uploaded: a session's later change is not undone.
      const now = await readAs(path).catch(() => null);
      if (!now || now.etag !== done.etag) { showToast(tr('files.replaceUndoChanged')); return; }
      try {
        await api.panel.remove(kind, id, path);
        await api.panel.restore(kind, id, done.id);
        await open(path, { fresh: true });
      } catch (e) {
        // Both versions stay in Ajustes › Papelera: the panel shows what is on disk now.
        showToast(tr('files.failed', { detail: e instanceof ApiError ? e.message : '' }));
        setFile(await readAs(path).catch(() => null));
      }
      setRefresh((n) => n + 1);
    });
  };
  const replaceAnyway = async () => {
    if (!file || !replaceClash) return;
    const now = await readAs(file.path).catch(() => null);
    if (now) await doReplace(replaceClash, now.etag);
  };
  /** `f`: the file just read again, when the render's `file` is not yet that one. */
  const download = async (f: Opened | null = file) => {
    if (!f) return;
    try {
      // What you download is the version «Reemplazar» will check against later.
      taken.current = { path: f.path, etag: f.etag };
      saveAs(await api.panel.download(kind, id, f.path), single?.name ?? f.path.split('/').pop() ?? 'file');
    } catch (e) { showToast(tr('files.failed', { detail: e instanceof ApiError ? e.message : '' })); }
  };

  const rendered = file ? renderedAs(file) : null;
  /** The places where both changed the same lines, as the merge view first counted them. */
  const clashCount = merging ? merging.count ?? merging.clashes.length : 0;
  const mark = file ? marks.get(file.path) : undefined;
  // Media has no text changes to show (an SVG shows its text on request); nor has a binary. A
  // picture git knows has its own: the last commit's beside the one on disk.
  const imageChanged = file?.preview === 'image' && !!mark && isOn('vcs');
  const hasChanges = ((!!change || !!mark) && !file?.preview && file?.text !== null) || imageChanged;
  const media = file?.preview && file.preview !== 'archive' ? file.preview : null;
  /** Read by Battuta's own readers: Word, Excel, PowerPoint, LibreOffice, epub; RTF as a rendered view. */
  const reader = file ? officeOf(file) : null;
  const readable = !!reader && (reader !== 'epub' || (mode === 'view' && !epubAsZip));
  const rtf = mode === 'doc' && rendered === 'rtf';
  /** The old binary ones (doc, xls, ppt…) keep a notice: change them on your computer. */
  const office = !!file && !reader && !file.preview && file.text === null && isOldOffice(file.path);
  useEffect(() => {
    if ((readable || rtf) && !officeMod) void import('./OfficeView.tsx').then(setOfficeMod, () => {});
  }, [readable, rtf]);
  const canOpen = !!file?.openable && !!appState.value?.capabilities?.openLocal;
  const openHere = async () => {
    if (!file) return;
    try { await api.panel.open(kind, id, file.path); } catch (e) { showToast(tr('files.failed', { detail: e instanceof ApiError ? e.message : '' })); }
  };
  /** «Imprimir» (spec 6): what this view prints as, once it can (a Word document once it is read). */
  const printAs = file && !merging ? printableAs(file, mode, readable ? reader : null) : null;
  const canPrint = !!printAs && (printAs !== 'office' || !!officePrint) && (printAs !== 'markdown' || !!docHtml);
  /** `back`: where focus returns when the dialog closes (the button or menu that asked). */
  const printNow = async (back: HTMLElement | null) => {
    if (!file || !printAs) return;
    // A .txt is printed as it is on screen, changes not yet saved included.
    const text = (printAs === 'text' && draft !== null ? draft : file.text) ?? '';
    const name = shownName(file.path);
    // The PDF's name: the file's, without its extension («informe», not «informe.md.pdf»).
    const title = name.replace(/\.[^.]+$/, '') || name;
    /** Past a cap: said now, before the dialog, and on paper at the end. */
    let cut: string | null = null;
    if (printAs === 'table') {
      const total = tableRows(text, file.path);
      if (total > PRINT_ROWS) cut = tr('files.printRowsCut', { n: countLabel(PRINT_ROWS), total: countLabel(total) });
    }
    const lines = printAs === 'text' ? text.split('\n') : [];
    if (lines.length > PRINT_LINES) cut = tr('files.printLinesCut', { n: countLabel(PRINT_LINES), total: countLabel(lines.length) });
    if (cut) showToast(cut);
    const fill = async (root: HTMLElement): Promise<void | (() => void)> => {
      if (printAs === 'markdown' && docRef.current) {
        // Its pictures are read from the folder after it is drawn: copied once they are in.
        await waitForPictures(docRef.current);
        const copy = docRef.current.cloneNode(true) as HTMLElement;
        root.append(copy);
        // Diagrams drawn again: light colours for white paper, and ids of their own (a copied
        // arrowhead would point at the hidden original's and not be drawn).
        if (copy.querySelector('figure.diagram')) await import('../lib/markdown.ts').then((m) => m.lightDiagrams(copy)).catch(() => {});
        return;
      }
      if (printAs === 'table') {
        render(h(TableView, { text, path: file.path, all: true }), root);
        return () => render(null, root);
      }
      if (printAs === 'office' && officePrint) return officePrint.fill(root);
      if (printAs === 'text') {
        const pre = document.createElement('pre');
        pre.className = 'print-text';
        pre.textContent = lines.slice(0, PRINT_LINES).join('\n');
        root.append(pre);
        if (cut) {
          const note = document.createElement('p');
          note.className = 'print-note';
          note.textContent = cut;
          root.append(note);
        }
      }
    };
    try {
      await printDocument({ title, fill, restoreTitle: pageTitle, focus: back });
    } catch (e) { showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' })); }
  };
  const currentDir = file?.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/')) : '';
  const treeItems: MenuEntry[] = [
    ...(writable ? [
      { label: tr('files.newFile'), run: () => void create(false) },
      { label: tr('files.newFolder'), run: () => void create(true) },
      { label: tr('files.uploadMenu'), run: () => upload.pick(currentDir) },
    ] : []),
    // What starts with a dot and what git ignores, out of sight until the person asks: the same rule in every folder.
    { label: tr(showHidden ? 'files.hideHidden' : 'files.showHidden'), run: () => setShowHidden(!showHidden), sep: writable },
    // Battuta's list of shortcuts (spec 6), with the editor's: where to find them from Ficheros.
    { label: tr('files.shortcuts'), run: () => go('settings', 'shortcuts') },
  ];
  /** A file's name as the page shows and saves it: the one given from outside (`single`), else its own. */
  const shownName = (path: string) => single?.name ?? path.split('/').pop() ?? path;
  const where = place ?? 'main';
  const filesRoot = useRef<HTMLDivElement>(null);
  // «Ampliar»: while tabs are open (closing one keeps it expanded while the next one
  // loads); with none left it ends, so the tree never goes away for nothing.
  const wide = expanded && tabs.length > 0;
  // Enlarged, the same icon in the same place says «Reducir» (and Esc, in its tooltip).
  const expandIcon: BarAction = wide
    ? { id: 'expand', label: tr('files.shrink'), icon: 'shrink', shrink: true, tip: `${tr('files.shrink')} · ${tr('files.shrinkKey')}`, run: () => setExpanded(false) }
    : { id: 'expand', label: tr('files.expand'), icon: 'expand', tip: tr('files.expandTitle'), run: () => setExpanded(true) };
  // No tab left: not expanded any more, so the next file opens beside the tree again.
  useEffect(() => { if (expanded && !wide) setExpanded(false); }, [expanded, wide]);
  // Embedded: the bar's links, «Descargar como…», «Imprimir», «Ampliar» and «Abrir», for the other bar.
  const views: FileViewActions['views'] = !file || merging ? [] : [
    ...(file.preview && file.text !== null ? [
      { id: 'view', label: tr('files.asImage'), on: mode === 'view', pick: () => setMode('view') },
      { id: 'file', label: tr('files.source'), on: mode === 'file', pick: () => setMode('file') },
    ] : []),
    ...(rendered && file.text !== null ? [
      { id: 'doc', label: tr(AS_LABEL[rendered]), on: mode === 'doc', pick: () => setMode('doc') },
      { id: 'file', label: tr('files.source'), on: mode === 'file', pick: () => setMode('file') },
    ] : []),
    ...(reader === 'epub' && mode === 'view' ? [
      { id: 'book', label: tr('files.asBook'), on: !epubAsZip, pick: () => setEpubAsZip(false) },
      { id: 'archive', label: tr('files.asArchive'), on: epubAsZip, pick: () => setEpubAsZip(true) },
    ] : []),
  ].filter((v, i, all) => all.findIndex((w) => w.id === v.id) === i);
  const exports: FileViewActions['exports'] = file && !merging
    ? exportChoices(file.path, shownName(file.path)).map((c) => ({ label: c.label, aria: c.aria, run: () => downloadAs(kind, id, file.path, c.to, shownName(file.path)) }))
    : [];
  // Printing reads what is on screen when pressed, not when the actions were last handed over.
  const printLatest = useRef<(back: HTMLElement | null) => void>(() => {});
  printLatest.current = (back) => void printNow(back);
  const actions: FileViewActions = {
    canPrint,
    print: (back) => printLatest.current(back ?? null),
    views,
    exports,
    expand: file ? () => setExpanded(true) : null,
    openHere: canOpen ? () => void openHere() : null,
  };
  // Handed over again only when something the other bar shows changed (not on every render).
  const actionsKey = embedded ? JSON.stringify([file?.path ?? null, file?.etag ?? null, canPrint, views.map((v) => [v.id, v.label, v.on]), exports.map((x) => x.label), canOpen]) : '';
  useEffect(() => { embedded?.onActions(actions); }, [actionsKey]);
  useEffect(() => () => embedded?.onActions(null), []);
  /** A rendered document (`paper`) is read on a sheet, here and embedded alike; code and plain text stay in the editor. */
  const onSheet = (doc: VNode, paper = true) => (paper ? <PaperSheet><ReadingBody>{doc}</ReadingBody></PaperSheet> : doc);
  /** A Word, ODT or RTF document read by the Office reader (not a sheet of numbers nor slides). */
  const officeDoc = rtf || (readable && !!reader && SHAPE[reader] === 'doc');
  /** On a sheet right now: a rendered Markdown file or a text document read by the Office reader. */
  const onPaper = (mode === 'doc' && rendered === 'markdown') || ((readable || rtf) && officeDoc);
  const showExpand = sheetExpand || !onPaper || wide;
  /**
   * The file's bar: the one of Entregables' reader (DocumentBar). The icons that fit, the rest and
   * the file's own actions in one «···»; «Guardar» never leaves it.
   */
  const fileBar = (f: Opened) => {
    const { dir } = splitPath(f.path);
    const icons: BarAction[] = [
      ...(hasChanges && !merging ? [{ id: 'changes', label: tr('files.changes'), pressedLabel: tr('files.file'), icon: 'diff' as const, pressed: mode === 'changes', run: () => setMode(mode === 'changes' ? (f.preview ? 'view' : rendered ? 'doc' : 'file') : 'changes') }] : []),
      { id: 'download', label: tr('files.download'), icon: 'download', server: true, run: () => void download() },
      ...(canPrint ? [{ id: 'print', label: tr('files.print'), icon: 'printer' as const, tip: tr('files.printTitle'), run: (back: HTMLElement | null) => void printNow(back) }] : []),
      ...(showExpand ? [expandIcon] : []),
    ];
    const menu: ActionMenuItem[][] = [
      views.filter((v) => !v.on).map((v) => ({ label: v.label, icon: 'file-text' as const, onClick: v.pick })),
      // «Descargar como Word / Excel» (spec 6): a Markdown or CSV file, converted by the server.
      exports.map((x) => ({ label: x.label, ariaLabel: x.aria, icon: 'download' as const, server: true, onClick: () => void x.run() })),
      canOpen ? [{ label: tr('files.openTitle'), icon: 'external' as const, onClick: () => void openHere() }] : [],
      [
        ...(isOn('history') && !single ? [{ label: tr('history.menu'), icon: 'history' as const, onClick: () => setHistoryOf(f.path) }] : []),
        ...(writable ? [{ label: tr('files.replaceMenu'), icon: 'file' as const, onClick: () => replaceInput.current?.click() }, { label: tr('files.rename'), icon: 'pencil' as const, onClick: () => void rename() }] : []),
      ],
      writable ? [{ label: tr('files.delete'), icon: 'trash' as const, danger: true, onClick: () => void remove() }] : [],
    ];
    return (
      <DocumentBar
        name={shownName(f.path)}
        path={f.path}
        image={f.preview === 'image'}
        meta={(!single && dir) || (f.text !== null && f.encoding !== 'utf-8') ? <>
          {!single && dir ? <span class="bt-reader-meta-item mono">{dir}</span> : null}
          {f.text !== null && f.encoding !== 'utf-8' ? <span class="bt-reader-meta-item" title={tr('files.encodingTitle')}>{ENCODING_NAME[f.encoding]}</span> : null}
        </> : null}
        icons={icons}
        leaveFirst={['print', 'expand', 'download', 'changes']}
        keep={wide ? 'expand' : undefined}
        // In the editor, or while merging (one view only: the merge, with its own Guardar); reading
        // the rendered document or its changes there is nothing to save.
        primary={f.text !== null && (mode === 'file' || !!merging) ? (
          <Button variant="primary" size="sm" disabled={!writable || f.damaged || (!merging && (mode !== 'file' || draft === null || draft === f.text))} onClick={() => void (merging ? saveMerged() : save())}>
            {tr('files.save')}
          </Button>
        ) : null}
        menu={menu}
        menuLabel={tr('files.fileMore')}
      />
    );
  };
  // Esc goes back while it is expanded, and the focus stays in the expanded view: what is behind it
  // cannot be reached with Tab (expanded-view.ts, shared with the reader's own «Ampliar»).
  useExpandedView(filesRoot, wide, () => setExpanded(false));
  /** A tab's id, for the view it labels: from its place in the list (a path can hold any character). */
  const tabId = (p: string) => `files-tab-${kind}-${id}-${tabs.indexOf(p)}`;
  return (
    <div ref={filesRoot} class={`files${wide ? ' expanded' : ''}`} onKeyDown={onPanelKey} {...(wide ? { role: 'dialog', 'aria-modal': 'true', 'aria-label': (single && active ? single.name : active) ?? tr('files.expand') } : {})}>
      {/* Expanded: the way back always in sight, also on a phone. With a document bar on screen
          it is «Reducir» in that bar; this line only when none is (a file's history). */}
      {wide && (embedded || !(file ? historyOf !== file.path || !isOn('history') : gone)) && (
        <div class="files-expanded-bar">
          <Button variant="ghost" size="sm" icon="sidebar-collapse" onClick={() => setExpanded(false)}>{tr('files.shrink')}</Button>
          <span class="meta tiny">{tr('files.shrinkKey')}</span>
        </div>
      )}
      {!single && <aside class={`files-tree${searching ? ' searching' : ''}`}>
        {searching && <ProjectSearch kind={kind as 'session'} id={id} writable={writable} hidden={showHidden} focusAt={searchFocus} onReplaced={(done) => void caughtUp(done)} onClose={() => setSearching(false)} />}
        {!searching && <>
        <div class="files-tools">
          <Input class="files-search" type="search" value={query} placeholder={where === 'main' ? tr('files.searchProject') : tr('files.searchIn', { where })} aria-label={tr('files.search')} onInput={(e) => setQuery((e.target as HTMLInputElement).value)} />
          <IconButton icon="search" label={tr('projectSearch.title')} tip={tr('projectSearch.open', { keys: tr(navigator.platform.startsWith('Mac') ? 'projectSearch.keysMac' : 'projectSearch.keysOther') })} ariaKeyshortcuts={navigator.platform.startsWith('Mac') ? 'Meta+Shift+F' : 'Control+Shift+F'} onClick={() => { setSearching(true); setSearchFocus((n) => n + 1); }} />
          {writable && <IconButton icon="upload" label={tr('files.uploadHere')} onClick={() => upload.pick('')} />}
          <div class="menu-anchor">
            <IconButton icon="more" label={tr('files.more')} expanded={menu === 'tree'} onClick={() => setMenu(menu === 'tree' ? null : 'tree')} />
            <Menu open={menu === 'tree'} onClose={() => setMenu(null)} class="tree-menu" label={tr('files.more')}><MenuItems items={treeItems} close={() => setMenu(null)} /></Menu>
          </div>
          {upload.input}
        </div>
        {/* The person's home folder as a project: private files live here, so its dots stay hidden. */}
        {homeProject && (
          <div class="files-home" role="note">
            <span>{tr('files.homeWarning')}</span>
            {!showHidden && <span class="meta tiny">{tr('files.homeHidden')}</span>}
          </div>
        )}
        {found !== null && (
          <ul class="tree">{found.length === 0 ? <li class="meta">{tr('files.noMatch')}</li> : found.map((p) => <li key={p}><button type="button" class={`tree-row${file?.path === p ? ' on' : ''}`} title={p} onClick={() => void open(p)}><FileIcon name={p} class="tree-icon" /><span class="tree-found"><span class="mono tree-name">{splitPath(p).name}</span>{splitPath(p).dir && <span class="mono tree-dir">{shortDir(splitPath(p).dir)}</span>}</span>{marks.get(p) && <span class="mono mark m-mod">{marks.get(p)}</span>}</button></li>)}</ul>
        )}
        {found === null && <FilesTree kind={kind} id={id} writable={writable} onOpen={(p) => void open(p)} selected={file?.path ?? null} refresh={refresh} hidden={showHidden} marks={marks} onHome={setHomeProject} onNoFiles={setNoFiles} onPickUpload={upload.pick} onDropUpload={upload.drop} />}
        {/* Only where git marks mean something. */}
        {repo === true && isOn('vcs') && <span class="meta tiny legend">{tr('files.legend')}</span>}
        </>}
      </aside>}
      <section class="files-main">
        {!single && tabs.length > 0 && <FileTabs tabs={tabs} active={active} unsaved={unsaved} tabId={tabId} view={`files-view-${kind}-${id}`} onOpen={(p) => void open(p, { how: 'tab' })} onClose={closeTab} />}
        <div class="files-view" id={`files-view-${kind}-${id}`} {...(!single && active && tabs.includes(active) ? { role: 'tabpanel', 'aria-labelledby': tabId(active) } : {})}>
          {roReason && !embedded && <div class="ro-notice">{tr('tabs.readOnly', { reason: tr(roReason) })}</div>}
          {!file && !gone && !noFiles && <EmptyNotice class="files-empty">{tr('files.empty')}</EmptyNotice>}
          {!file && gone && (
            // Deleted from disk, so only the last commit's; nothing to save, rename or download here.
            <>
              {!embedded && (
                <DocumentBar
                  name={shownName(gone.path)}
                  path={gone.path}
                  meta={<span class="bt-reader-meta-item">{tr('files.changes')}</span>}
                  icons={[expandIcon]}
                  keep={wide ? 'expand' : undefined}
                  menu={[]}
                  menuLabel={tr('files.fileMore')}
                />
              )}
              <ImageChanges key={gone.path} name={shownName(gone.path)} status="D" version={gone.path} loadBefore={() => Promise.resolve(gone.head)} loadAfter={() => Promise.reject(new Error('gone'))} />
            </>
          )}
          {file && historyOf === file.path && isOn('history') && (
            <FileHistory kind={kind} id={id} path={file.path} etag={file.etag} writable={writable} unsaved={draft !== null && draft !== file.text} {...(sessionName ? { sessionName } : {})}
              onClose={() => setHistoryOf(null)} onRestored={() => { setHistoryOf(null); void reload(); setRefresh((n) => n + 1); }} />
          )}
          {file && (historyOf !== file.path || !isOn('history')) && (
            <>
              {/* Embedded: the other bar carries all of this (`onActions`). */}
              {!embedded && fileBar(file)}
              {!embedded && <input ref={replaceInput} class="files-replace-input" type="file" hidden onChange={(e) => { const f = (e.target as HTMLInputElement).files?.[0]; if (f) replaceWith(f); (e.target as HTMLInputElement).value = ''; }} />}
              {replaceClash && (
                <div class="files-conflict" role="alert">
                  <span class="grow">{tr('files.replaceConflict', { name: sessionName ?? tr('files.theSession') })}</span>
                  {file.binary && !file.preview
                    ? <Button variant="link" onClick={() => void reload().then((f) => { setReplaceClash(null); return download(f); })}>{tr('files.downloadTheirs')}</Button>
                    : <Button variant="link" onClick={() => void reload().then(() => setReplaceClash(null))}>{tr('files.seeTheirs')}</Button>}
                  <Button variant="link" onClick={() => void replaceAnyway()}>{tr('files.replaceAnyway')}</Button>
                </div>
              )}
              {conflict && !merging && (
                <div class="files-conflict" role="alert">
                  <span class="grow">{tr('files.conflictBy', { name: sessionName ?? tr('files.theSession') })}</span>
                  <Button variant="link" onClick={() => void startMerge('compare')}>{tr('files.seeTheirs')}</Button>
                  <Button variant="link" onClick={() => void startMerge('merge')}>{tr('files.merge')}</Button>
                  <Button variant="link" onClick={() => void keepMine()}>{tr('files.keepMine')}</Button>
                </div>
              )}
              {merging && (
                <div class="files-merge-head" role="status">
                  <div class="files-merge-text">
                    <span>{merging.how === 'compare' ? tr('files.compareNote', { name: sessionName ?? tr('files.theSession') })
                      : tr(merging.theirsIn === 0 ? 'files.mergedNone' : merging.theirsIn === 1 ? 'files.mergedOne' : 'files.mergedN', { n: merging.theirsIn })}</span>
                    {clashCount > 0 && <span class="files-merge-clash">{tr(clashCount === 1 ? 'files.clashOne' : 'files.clashN', { n: clashCount })}</span>}
                    <span class="meta">{tr(left === 0 ? 'files.leftNone' : left === 1 ? 'files.leftOne' : 'files.leftN', { n: left })}</span>
                  </div>
                  {merging.how === 'compare' && <Button variant="link" onClick={mergeFromCompare}>{tr('files.merge')}</Button>}
                  <Button variant="link" onClick={takeTheirs}>{tr('files.takeTheirs')}</Button>
                  <Button variant="link" onClick={backToMine}>{tr('files.backToMine')}</Button>
                </div>
              )}
              {goneFromDisk && <p class="file-notice" role="status">{tr('files.goneFromDisk')}</p>}
            {file.sniffed && <p class="file-notice">{tr('files.sniffed', { ext: extOf(file.path) || '—', real: file.sniffed.slice(1).toUpperCase() })}</p>}
              {file.wrongType && <p class="file-notice">{tr(file.text !== null && looksLikeHtml(file.text) ? 'files.wrongTypeHtml' : 'files.wrongType', { ext: extOf(file.path) })}</p>}
              {file.damaged && <p class="file-notice">{tr('files.damaged')}</p>}
              {file.binary && !file.preview && !office && !reader && <EmptyNotice class="files-empty">{tr('files.binary')}</EmptyNotice>}
              {office && (
                // A Word or Excel file is changed on your computer and put back with «Reemplazar…».
                <div class="office-notice">
                  <p class="office-title">{tr('files.officeTitle')}</p>
                  {writable && <p>{tr('files.officeReplace')}</p>}
                  <div class="actions">
                    <Button onClick={() => void download()}>{tr('files.download')}</Button>
                    {writable && <Button onClick={() => replaceInput.current?.click()}>{tr('files.replaceMenu')}</Button>}
                  </div>
                </div>
              )}
              {mode === 'view' && media && <MediaView kind={media} name={shownName(file.path)} version={`${file.path}:${file.etag}`} load={(s) => api.panel.view(kind, id, file.path, s)} />}
              {mode === 'view' && file.preview === 'archive' && !readable && <ArchiveView kind={kind} id={id} file={file} />}
              {(readable || rtf) && (
                // A reading view; the original, with «Descargar», and a new version with «Reemplazar…».
                <div class="office-bar">
                  <p class="meta tiny">{tr('files.officeNote')}</p>
                  {/* «Descargar» is the document bar's (or the reader's, embedded). */}
                  {writable && reader && <Button onClick={() => replaceInput.current?.click()}>{tr('files.replaceMenu')}</Button>}
                </div>
              )}
              {(readable || rtf) && (officeMod
                ? onSheet(<officeMod.OfficeView kind={kind} id={id} file={file} onPrintable={(fill) => setOfficePrint(fill ? { fill } : null)} />, officeDoc)
                : <p class="meta files-empty">{tr('files.loading')}</p>)}
              {file.tooBig && !office && !reader && !(mode === 'doc' && (rendered === 'mail' || rendered === 'rtf')) &&<EmptyNotice class="files-empty">{tr('files.tooBig', { size: `${Math.round(file.size / 1024)} KB` })}</EmptyNotice>}
              {lacking && <p class="meta copy-pieces" role="status">{lacking}</p>}
              {downloadNote && <p class="meta copy-download-note">{downloadNote}</p>}
              {mode === 'doc' && rendered === 'markdown' && onSheet(<article class="doc" ref={docRef} dangerouslySetInnerHTML={{ __html: docHtml }} />)}
              {mode === 'doc' && rendered === 'page' && file.text !== null && <PageFrame html={pageHtml ?? file.text} title={file.path} note={tr('files.pageNote')} />}
              {mode === 'doc' && rendered === 'table' && file.text !== null && <TableView text={file.text} path={file.path} />}
              {mode === 'doc' && rendered === 'mail' && <MailView kind={kind} id={id} file={file} />}
              {mode === 'doc' && rendered === 'calendar' && file.text !== null && <CalendarView text={file.text} />}
              {mode === 'doc' && rendered === 'contact' && file.text !== null && <ContactsView text={file.text} />}
              {mode === 'doc' && rendered === 'json' && file.text !== null && <JsonTree text={file.text} />}
              {mode === 'doc' && rendered === 'xml' && file.text !== null && <XmlTree text={file.text} />}
              {mode === 'changes' && file.preview === 'image' && (imageChanged
                ? <ImageChanges key={file.path} name={shownName(file.path)} status={mark === 'A' ? 'A' : 'M'} version={`${file.path}:${file.etag}:${mark}`}
                    loadBefore={(s) => api.panel.headView(kind, id, file.path, s)} loadAfter={(s) => api.panel.view(kind, id, file.path, s)} />
                : <EmptyNotice>{tr('files.noChanges')}</EmptyNotice>)}
              {mode === 'changes' && file.preview !== 'image' && (change ? <LinesDiff before={change.before} after={change.after} />
                : mark === 'A' ? <LinesDiff before="" after={file.text ?? ''} />
                : gitDiff === null ? null : gitDiff.trim() ? <GitDiff text={gitDiff} /> : <EmptyNotice>{tr('files.noChanges')}</EmptyNotice>)}
              {mode === 'file' && file.text !== null && !merging && <div class="editor-box" ref={box} />}
              {merging && <div class="editor-box merge-box" ref={mergeBox} />}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
