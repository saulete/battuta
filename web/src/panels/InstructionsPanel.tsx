import { useEffect, useRef, useState } from 'preact/hooks';
import { appState, go, t } from '../store.ts';
import { Button, Dialog } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { askConfirm } from '../confirm.ts';
import { showToast } from '../toast.ts';
import { SESSION_KEY } from '../boot.ts';
import { ASSISTANT_NAMES } from '../../../src/shared/assistants.ts';
import { isOn } from '../modules.ts';
import {
  COMMON_INSTRUCTIONS, IMPORT_COMMON, INSTRUCTIONS_NAMES, OWN_INSTRUCTIONS, assistantsOn, fileOf, instructionsState, linkCopiable, linkNotReadBy, readersOf, textReadBy,
  type InstructionsFileView, type InstructionsName, type InstructionsView,
} from '../../../src/shared/instructions.ts';
import '../../styles/instructions.css';

/** A write the panel runs, busy meanwhile. */
interface Job { (): Promise<void> }
/** How often the tab looks again, as Ficheros does for an open file: another person or a session saved. */
const LOOK_MS = 3000;

/** A file being edited: its text now, the text it opened with, and the tag of that one on disk. */
interface Draft { text: string; orig: string; base: string | null; /** The plain view's single editor for both: the other file's tag. */ pair: string | null; theirs: boolean }
type Drafts = Partial<Record<InstructionsName, Draft>>;
const dirty = (d: Draft | undefined): boolean => !!d && d.text !== d.orig;

/**
 * The drafts of each panel, by its kind and id (`project:p1`), kept while the tab is left, as Ficheros
 * keeps its open tabs: coming back brings what was typed, with its conflict. Only panels with
 * something to keep (text to save, or a conflict) are in it. They belong to whoever is signed in on
 * this page (its session, which changes with the person): another sign-in starts with none, so one
 * person never sees another's draft (several people may share a browser on a server).
 */
const keptDrafts = new Map<string, Drafts>();
let keptFor: string | null = null;
const signedInAs = (): string => { try { return localStorage.getItem(SESSION_KEY) ?? ''; } catch { return ''; } };
/** The map, emptied first when the person signed in on this page is not the one it was kept for. */
function draftsMap(): Map<string, Drafts> {
  const who = signedInAs();
  if (who !== keptFor) { keptDrafts.clear(); keptFor = who; }
  return keptDrafts;
}
function keepDrafts(scope: string, d: Drafts): void {
  const worth = Object.values(d).some((x) => dirty(x) || !!x?.theirs);
  if (worth) draftsMap().set(scope, d);
  else draftsMap().delete(scope);
}
/** Tests: nothing kept from one to the next. */
export const forgetInstructionDrafts = () => keptDrafts.clear();
/** Tests: the panels with drafts kept. */
export const keptInstructionPanels = (): string[] => [...draftsMap().keys()];

/**
 * What the tab shows for what the folder has (its six states), asked of the table in
 * shared/instructions.ts, never of an assistant's name. `plain` (version control off): one editor
 * and no file or assistant names where one text serves; both files written at once when they hold the same text and each one
 * is read by an assistant the person has.
 */
/** A plain file whose text the tab can show and save. */
const editable = (f: InstructionsFileView): boolean => (f.kind === 'file' || f.kind === 'imports') && f.text !== null;

/** What the tab says of a link whose text it does not show, and what «Sustituirlo por una copia» would do. */
const LINK_SAID = { outside: 'instructions.linkOutside', missing: 'instructions.linkMissing', folder: 'instructions.linkFolder', forbidden: 'instructions.linkForbidden', 'not-text': 'instructions.linkNotText' } as const;
const COPY_BODY = { outside: 'instructions.copyBodyOutside', missing: 'instructions.copyBodyMissing', forbidden: 'instructions.copyBodyForbidden' } as const;

interface Layout { lead: string | null; warn: boolean; editors: InstructionsName[]; merged: boolean; move: boolean; create: boolean; links: InstructionsFileView[]; others: InstructionsName[]; named: boolean }

function layoutOf(v: InstructionsView, plain: boolean, audience: readonly string[], names: (ids: string[]) => string): Layout {
  const tr = t.value;
  const files = v.files;
  const state = instructionsState(files);
  const others = files.filter((f) => f.kind === 'other').map((f) => f.name);
  const base: Layout = { lead: null, warn: false, editors: [], merged: false, move: false, create: false, links: [], others, named: !plain };
  const readers = (n: InstructionsName) => readersOf(n, files, audience);
  switch (state) {
    case 'common':
      return { ...base, editors: [COMMON_INSTRUCTIONS], lead: plain ? null : tr('instructions.readBy', { names: names(readers(COMMON_INSTRUCTIONS)) }) };
    case 'linked':
      return { ...base, editors: [COMMON_INSTRUCTIONS], lead: plain ? null : `${tr('instructions.linked', { own: OWN_INSTRUCTIONS, common: COMMON_INSTRUCTIONS })} ${tr('instructions.readBy', { names: names(readers(COMMON_INSTRUCTIONS)) })}` };
    case 'own': {
      // Never offered for a file that cannot be read here: its text would not reach AGENTS.md.
      const readable = fileOf(files, OWN_INSTRUCTIONS).text !== null;
      if (!plain) return { ...base, editors: [OWN_INSTRUCTIONS], warn: true, move: readable, lead: tr('instructions.ownOnly', { names: names(readers(OWN_INSTRUCTIONS)) }) };
      // Plain: offered only when one of the person's assistants is left out.
      const leftOut = audience.some((a) => textReadBy(a, files) === null);
      return { ...base, editors: [OWN_INSTRUCTIONS], warn: leftOut, move: leftOut && readable, lead: leftOut ? tr('instructions.ownOnlyOffice') : null };
    }
    case 'both': {
      const common = fileOf(files, COMMON_INSTRUCTIONS);
      const own = fileOf(files, OWN_INSTRUCTIONS);
      if (plain && common.text !== null && common.text === own.text) {
        const rc = readers(COMMON_INSTRUCTIONS).length > 0;
        const ro = readers(OWN_INSTRUCTIONS).length > 0;
        if (rc && ro) return { ...base, editors: [COMMON_INSTRUCTIONS], merged: true };
        if (rc !== ro) return { ...base, editors: [rc ? COMMON_INSTRUCTIONS : OWN_INSTRUCTIONS] };
      }
      // Both are written over: each must be readable.
      return { ...base, editors: [OWN_INSTRUCTIONS, COMMON_INSTRUCTIONS], warn: true, move: common.text !== null && own.text !== null, named: true, lead: tr(plain ? 'instructions.bothOffice' : 'instructions.both') };
    }
    case 'none':
      return { ...base, create: fileOf(files, COMMON_INSTRUCTIONS).kind === 'none', lead: tr('instructions.none') };
    case 'symlink':
      return { ...base, named: true, links: files.filter((f) => f.kind === 'link'), editors: files.filter((f) => f.kind === 'file' || f.kind === 'imports').map((f) => f.name) };
  }
}

/**
 * Back from the editor, opened from the «…»: to the chat or the summary, the focus on the «…»
 * it came from (the header's, there before and after).
 */
export function closeInstructions(route: 'project' | 'session', id: string): void {
  go(route, id);
  document.querySelector<HTMLElement>(`${route === 'project' ? '.project-head' : '.session-head'} [data-more]`)?.focus();
}

export function InstructionsPanel({ kind, id, writable, worktree, onClose }: { kind: 'project' | 'session'; id: string; writable: boolean; /** A session in its own folder: they are that folder's, not the project's. */ worktree?: boolean; /** «Cerrar». */ onClose?: () => void }) {
  const tr = t.value;
  // The module decides, never the start: with version control on, file names and who reads each;
  // without it, the plain view.
  const plain = !isOn('vcs');
  // It speaks of the assistants this person has on.
  const audience: readonly string[] = assistantsOn({ opencode: !!appState.value?.opencode?.on });
  const lang = appState.value?.lang ?? 'es';
  const names = (ids: string[]) => new Intl.ListFormat(lang, { type: 'conjunction' }).format(ids.map((a) => (ASSISTANT_NAMES as Record<string, string>)[a] ?? a));
  const [view, setView] = useState<InstructionsView | null>(null);
  const [failed, setFailed] = useState(false);
  const scope = `${kind}:${id}`;
  const [drafts, setDraftsState] = useState<Drafts>(() => draftsMap().get(scope) ?? {});
  /**
   * Every change of the drafts, kept in the map as it is made (Preact runs the updater at once), so
   * a keystroke followed straight away by leaving the tab is not lost.
   */
  const setDrafts = (f: (d: Drafts) => Drafts) => setDraftsState((prev) => {
    const next = f(prev);
    if (next !== prev) keepDrafts(scope, next);
    return next;
  });
  const [alert, setAlert] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  const busyRef = useRef(false);
  busyRef.current = busy || moving;
  /** What the refresh decides with, as of the last drawing (the timer keeps its first closure). */
  const ctx = useRef({ plain, audience });
  ctx.current = { plain, audience };
  /** Each look is numbered: an answer older than the newest one asked is dropped. */
  const seq = useRef(0);
  const heading = useRef<HTMLHeadingElement>(null);
  // Opened from a «…» whose entry is gone with the menu: the focus to the editor's heading.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !onClose || !heading.current) return;
    opened.current = true;
    if (!document.activeElement || document.activeElement === document.body) heading.current.focus();
  });

  /**
   * What is on disk now, into the editors: a clean one follows it; one with changes is never
   * dropped nor hidden, whatever happened to its file (changed, gone, a link now): it keeps the text
   * and is told. The other file's tag counts only for the plain view's single editor of both.
   */
  const take = (v: InstructionsView) => {
    setView(v);
    setFailed(false);
    const merged = layoutOf(v, ctx.current.plain, ctx.current.audience, () => '').merged;
    const ownTag = fileOf(v.files, OWN_INSTRUCTIONS).etag;
    setDrafts((prev) => {
      const next: Drafts = {};
      for (const name of INSTRUCTIONS_NAMES) {
        const f = fileOf(v.files, name);
        const p = prev[name];
        if (p && p.text !== p.orig) {
          next[name] = { ...p, theirs: p.theirs || !editable(f) || p.base !== f.etag || (merged && p.pair !== ownTag) };
          continue;
        }
        if (editable(f)) next[name] = { text: f.text!, orig: f.text!, base: f.etag, pair: merged && name === COMMON_INSTRUCTIONS ? ownTag : null, theirs: false };
      }
      return next;
    });
  };
  const load = async () => {
    const mine = ++seq.current;
    try {
      const v = await api.panel.instructions(kind, id);
      if (live.current && mine === seq.current) take(v);
    } catch { if (live.current && mine === seq.current) setFailed(true); }
  };
  useEffect(() => {
    live.current = true;
    void load();
    const timer = setInterval(() => { if (!document.hidden && !busyRef.current) void load(); }, LOOK_MS);
    return () => { live.current = false; clearInterval(timer); };
  }, [kind, id]);

  if (failed && !view) return (
    <div class="instr-tab"><div class="instr-body">
      <p class="meta" role="alert">{tr('instructions.loadFailed')}</p>
      <Button type="button" onClick={() => void load()}>{tr('instructions.retry')}</Button>
    </div></div>
  );
  if (!view) return <div class="instr-tab"><p class="meta instr-body">{tr('instructions.loading')}</p></div>;

  const can = writable && view.writable;
  const L = layoutOf(view, plain, audience, names);
  const errorText = (e: unknown) => (e instanceof ApiError ? e.message : String(e));
  const run = async (f: Job) => {
    setBusy(true);
    setAlert(null);
    try { await f(); } catch (e) { setAlert(tr('instructions.failed', { error: errorText(e) })); } finally { setBusy(false); await load(); }
  };
  /** What writing one or two files said, for the person: a conflict wrote nothing; a failure says which one was written. */
  const told = (r: { written: InstructionsName[]; conflict?: InstructionsName; failed?: InstructionsName; unreadable?: InstructionsName }, done: string) => {
    if (r.conflict) setAlert(tr('instructions.changedNothing', { name: r.conflict }));
    else if (r.unreadable) setAlert(tr('instructions.unreadable', { name: r.unreadable }));
    else if (r.failed) setAlert(tr('instructions.partial', { written: r.written.join(', '), failed: r.failed }));
    else showToast(done);
  };
  const setText = (n: InstructionsName, text: string) => setDrafts((d) => (d[n] ? { ...d, [n]: { ...d[n], text } } : d));
  const takeTheirs = (n: InstructionsName) => setDrafts((d) => {
    const f = fileOf(view.files, n);
    if (!editable(f)) return d;
    return { ...d, [n]: { text: f.text!, orig: f.text!, base: f.etag, pair: L.merged && n === COMMON_INSTRUCTIONS ? fileOf(view.files, OWN_INSTRUCTIONS).etag : null, theirs: false } };
  });
  /** Thrown away on purpose: the editor follows the file as it is now, or goes. */
  const discard = (n: InstructionsName) => setDrafts((d) => {
    const { [n]: _gone, ...rest } = d;
    const f = fileOf(view.files, n);
    return editable(f) ? { ...rest, [n]: { text: f.text!, orig: f.text!, base: f.etag, pair: L.merged && n === COMMON_INSTRUCTIONS ? fileOf(view.files, OWN_INSTRUCTIONS).etag : null, theirs: false } } : rest;
  });
  const copyText = async (n: InstructionsName) => {
    const text = drafts[n]?.text ?? '';
    try { await navigator.clipboard.writeText(text); showToast(tr('instructions.copiedText')); } catch { /* it is on screen to copy by hand */ }
  };
  /**
   * A save's answer, into the draft as it is NOW, never the one sent: what was typed while it was on
   * its way stays, still to save. Saved: `sent` is what the file holds, with its new tag. Refused:
   * only the conflict is marked.
   */
  const answered = (n: InstructionsName, sent: string, r: { saved: true; base: string | null; pair: string | null } | { saved: false }) => setDrafts((x) => {
    const cur = x[n];
    if (!cur) return x;
    return { ...x, [n]: r.saved ? { ...cur, orig: sent, base: r.base, pair: r.pair, theirs: false } : { ...cur, theirs: true } };
  });
  /** The file is gone: what was typed becomes it, only if nothing took its name meanwhile. */
  const saveNew = (n: InstructionsName) => run(async () => {
    const d = drafts[n];
    if (!d) return;
    let r;
    try { r = await api.panel.write(kind, id, n, d.text, null); } catch (e) {
      // Someone made one with that name meanwhile: nothing written, the text kept.
      if (e instanceof ApiError && e.status === 409) { setAlert(tr('instructions.changedNothing', { name: n })); return; }
      throw e;
    }
    if ('conflict' in r) { setAlert(tr('instructions.changedNothing', { name: n })); return; }
    answered(n, d.text, { saved: true, base: r.etag, pair: null });
    showToast(tr('instructions.saved'));
  });
  const save = (n: InstructionsName) => run(async () => {
    const d = drafts[n];
    if (!d) return;
    if (L.merged) {
      const r = await api.panel.instructionsWrite(kind, id, [{ name: COMMON_INSTRUCTIONS, text: d.text, etag: d.base }, { name: OWN_INSTRUCTIONS, text: d.text, etag: d.pair }]);
      if (r.conflict) { answered(n, d.text, { saved: false }); setAlert(tr('instructions.conflictOffice')); return; }
      // Both written: their new tags, so typing on right away is never taken for someone else's change.
      if (!r.failed) answered(n, d.text, { saved: true, base: r.etags?.[COMMON_INSTRUCTIONS] ?? null, pair: r.etags?.[OWN_INSTRUCTIONS] ?? null });
      told(r, tr('instructions.saved'));
      return;
    }
    const r = await api.panel.write(kind, id, n, d.text, d.base);
    if ('conflict' in r) { answered(n, d.text, { saved: false }); setAlert(plain ? tr('instructions.conflictOffice') : tr('instructions.conflict', { name: n })); return; }
    answered(n, d.text, { saved: true, base: r.etag, pair: null });
    showToast(tr('instructions.saved'));
  });
  const create = () => run(async () => {
    told(await api.panel.instructionsWrite(kind, id, [{ name: COMMON_INSTRUCTIONS, text: tr('instructions.starter'), etag: null }]), tr('instructions.created'));
  });
  const copy = (f: InstructionsFileView) => askConfirm({
    title: tr('instructions.copyTitle'), body: tr(f.text === null && f.unread && f.unread in COPY_BODY ? COPY_BODY[f.unread as keyof typeof COPY_BODY] : 'instructions.copyBody', { name: f.name }), action: tr('instructions.copy'),
    onYes: () => run(async () => {
      const r = await api.panel.instructionsCopy(kind, id, f.name, f.etag);
      if ('conflict' in r) setAlert(tr('instructions.changedNothing', { name: f.name }));
      else showToast(tr('instructions.copied'));
    }),
  });
  /** The layout's editors, and any draft with changes it would not show: never hidden. */
  const shown = [...L.editors, ...INSTRUCTIONS_NAMES.filter((n) => !L.editors.includes(n) && dirty(drafts[n]))];
  // «Pasar a AGENTS.md» writes both files: not while either has text to save or discard.
  const moveBlocked = INSTRUCTIONS_NAMES.some((n) => dirty(drafts[n]));
  const textOf = (n: InstructionsName) => drafts[n]?.text ?? fileOf(view.files, n).text ?? '';
  const baseOf = (n: InstructionsName) => (fileOf(view.files, n).kind === 'none' ? null : drafts[n]?.base ?? fileOf(view.files, n).etag);
  const move = (text: string) => run(async () => {
    setMoving(false);
    const r = await api.panel.instructionsWrite(kind, id, [{ name: COMMON_INSTRUCTIONS, text, etag: baseOf(COMMON_INSTRUCTIONS) }, { name: OWN_INSTRUCTIONS, text: IMPORT_COMMON, etag: baseOf(OWN_INSTRUCTIONS) }]);
    // The clean drafts of what it wrote follow the disk now; one typed in while it was on its way
    // stays, and the next look marks its conflict. A conflict or an unreadable file wrote nothing.
    if (r.written.length) setDrafts((x) => Object.fromEntries(Object.entries(x).filter(([k, d]) => !r.written.includes(k as InstructionsName) || dirty(d))) as Drafts);
    told(r, tr('instructions.moved'));
  });

  return (
    <div class="instr-tab">
      <div class="instr-body">
        <div class="instr-head">
          <h2 class="h2 grow" ref={heading} tabIndex={-1}>{tr('instructions.title')}</h2>
          {onClose && <Button variant="ghost" type="button" onClick={onClose}>{tr('instructions.close')}</Button>}
        </div>
        <p class="meta instr-intro">
          {tr(plain ? 'instructions.introOffice' : 'instructions.intro')}
          {worktree && <> {tr(plain ? 'instructions.introWorktreeOffice' : 'instructions.introWorktree')}</>}
        </p>
        {!can && <p class="meta instr-ro">{tr('instructions.readOnly')}</p>}
        {alert && <div class="files-conflict instr-alert" role="alert"><span class="grow">{alert}</span></div>}
        {L.lead && (
          <div class={`instr-lead${L.warn ? ' warn' : ''}`} role="status">
            <span class="grow">{L.lead}</span>
            {L.move && can && <>
              <Button type="button" disabled={busy || moveBlocked} aria-describedby={moveBlocked ? `instr-blocked-${kind}-${id}` : undefined} onClick={() => setMoving(true)}>{tr(plain ? 'instructions.moveOffice' : 'instructions.move')}</Button>
              {moveBlocked && <span class="meta tiny" id={`instr-blocked-${kind}-${id}`}>{tr('instructions.moveBlocked')}</span>}
            </>}
            {L.create && can && <Button variant="primary" type="button" disabled={busy} onClick={() => void create()}>{tr('instructions.create')}</Button>}
          </div>
        )}
        {L.others.map((n) => <p key={n} class="meta instr-other">{tr('instructions.other', { name: n })}</p>)}
        <div class={`instr-files${shown.length + L.links.length > 1 ? ' two' : ''}`}>
          {shown.map((n) => {
            const f = fileOf(view.files, n);
            const d = drafts[n];
            // Typed in, and its file changed under it so that the layout would not show it, or it is gone or a link.
            const kept = !!d && d.text !== d.orig && (!editable(f) || !L.editors.includes(n));
            const field = `instr-${kind}-${id}-${n.replace(/\W/g, '-')}`;
            const label = L.named ? tr('instructions.editorLabel', { name: n }) : tr('instructions.editorLabelOffice');
            const read = readersOf(n, view.files, audience);
            return (
              <section key={n} class="instr-file" aria-label={label}>
                {L.named && <h3 class="instr-name">{n}</h3>}
                {L.named && !plain && <p class="meta tiny instr-readers">{read.length ? tr('instructions.readBy', { names: names(read) }) : tr('instructions.readByNobody')}</p>}
                {kept && (
                  <div class="files-conflict" role="alert">
                    <span class="grow">{tr('instructions.kept', { name: n })}</span>
                    <Button type="button" onClick={() => void copyText(n)}>{tr('instructions.copyText')}</Button>
                    {can && f.kind === 'none' && <Button type="button" disabled={busy} onClick={() => void saveNew(n)}>{tr('instructions.saveNew')}</Button>}
                    <Button type="button" onClick={() => discard(n)}>{tr('instructions.discard')}</Button>
                  </div>
                )}
                {!kept && d?.theirs && (
                  <div class="files-conflict" role="alert">
                    <span class="grow">{plain ? tr('instructions.conflictOffice') : tr('instructions.conflict', { name: n })}</span>
                    <Button type="button" onClick={() => void copyText(n)}>{tr('instructions.copyText')}</Button>
                    <Button type="button" onClick={() => takeTheirs(n)}>{tr('instructions.takeTheirs')}</Button>
                  </div>
                )}
                {!d ? <p class="meta">{tr('instructions.notText', { name: n })}</p> : (
                  <>
                    <label class="sr-only" for={field}>{label}</label>
                    <textarea id={field} class="instr-editor" value={d.text} readOnly={!can} spellcheck={false}
                      onInput={(e) => setText(n, (e.target as HTMLTextAreaElement).value)}
                      onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (can && d.text !== d.orig && !busy) void save(n); } }} />
                    {can && !kept && <div class="actions"><Button variant="primary" type="button" disabled={busy || d.text === d.orig} onClick={() => void save(n)}>{tr('instructions.save')}</Button></div>}
                    {/* Read only now (the session closed) with text still to save: it can be taken away. */}
                    {!can && dirty(d) && !kept && !d.theirs && <div class="actions"><Button type="button" onClick={() => void copyText(n)}>{tr('instructions.copyText')}</Button></div>}
                  </>
                )}
              </section>
            );
          })}
          {L.links.map((f) => {
            const notRead = linkNotReadBy(f.name, audience);
            return (
              <section key={f.name} class="instr-file instr-link" aria-label={f.name}>
                <h3 class="instr-name">{f.name}</h3>
                <p class="meta">{tr('instructions.link', { name: f.name })}{!plain && notRead.length > 0 && <> {tr('instructions.linkNotRead', { names: names(notRead), name: f.name })}</>}</p>
                {f.text === null ? <p class="meta">{tr(LINK_SAID[f.unread ?? 'not-text'])}</p> : <pre class="instr-shown" tabIndex={0} aria-label={f.name}>{f.text}</pre>}
                {can && (linkCopiable(f)
                  ? <div class="actions"><Button type="button" disabled={busy} onClick={() => copy(f)}>{tr('instructions.copy')}</Button></div>
                  : <p class="meta tiny">{tr('instructions.linkNoCopy')}</p>)}
              </section>
            );
          })}
        </div>
      </div>
      {moving && <MoveDialog view={view} plain={plain} textOf={textOf} fallback={() => heading.current} onCancel={() => setMoving(false)} onMove={(text) => void move(text)} />}
    </div>
  );
}

/**
 * The confirmation of «Pasar a AGENTS.md»: which files change, that Git will show it, and, with two
 * texts, both of them and the choice of which one stays in the common file (none chosen for the person).
 */
function MoveDialog({ view, plain, textOf, fallback, onCancel, onMove }: { view: InstructionsView; plain: boolean; textOf: (n: InstructionsName) => string; /** Where focus goes when what opened the dialog is gone or disabled. */ fallback: () => HTMLElement | null; onCancel: () => void; onMove: (text: string) => void }) {
  const tr = t.value;
  const two = instructionsState(view.files) === 'both';
  const [pick, setPick] = useState<InstructionsName | null>(two ? null : OWN_INSTRUCTIONS);
  const content = useRef<HTMLDivElement>(null);
  const title = tr(plain ? 'instructions.moveOffice' : 'instructions.move');
  return (
    <Dialog
      class="instr-move"
      title={title}
      onClose={onCancel}
      fallbackFocus={fallback}
      initialFocus={() => content.current?.querySelector<HTMLElement>('input:not([disabled]), button:not([disabled]), [tabindex="0"]') ?? null}
      actions={<>
        <Button type="button" onClick={onCancel}>{tr('instructions.cancel')}</Button>
        <Button variant="primary" type="button" disabled={!pick} onClick={() => { if (pick) onMove(textOf(pick)); }}>{title}</Button>
      </>}
    >
      <div ref={content}>
        <p>{tr(plain ? 'instructions.moveBodyOffice' : two ? 'instructions.moveBodyBoth' : 'instructions.moveBody')}</p>
        <p class="meta">{tr('instructions.moveGit')}</p>
        {two && (
          <fieldset class="instr-choose">
            <legend>{tr('instructions.moveChoose')}</legend>
            {INSTRUCTIONS_NAMES.map((n) => {
              // A text that cannot be read here is never the one kept.
              const readable = fileOf(view.files, n).text !== null;
              return (
                <div key={n} class="instr-choice">
                  <label>
                    <input type="radio" name="instr-move-pick" checked={pick === n} disabled={!readable} onChange={() => setPick(n)} />
                    {' '}{tr('instructions.keep', { name: n })}
                  </label>
                  {readable
                    ? <pre class="instr-shown" tabIndex={0} aria-label={tr('instructions.editorLabel', { name: n })}>{textOf(n)}</pre>
                    : <p class="meta">{tr('instructions.notText', { name: n })}</p>}
                </div>
              );
            })}
          </fieldset>
        )}
      </div>
    </Dialog>
  );
}
