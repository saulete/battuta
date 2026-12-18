import { EditorView } from 'codemirror';
import { Compartment, EditorState, Prec, StateField, RangeSetBuilder, type Extension, type StateEffect, type Text } from '@codemirror/state';
import { Decoration, keymap, type DecorationSet } from '@codemirror/view';
import { gotoLine } from '@codemirror/search';
import { clampSpot, lineSelection, type EditorSpot } from './goto-line.ts';
import { MergeView, unifiedMergeView, getChunks, getOriginalDoc, updateOriginalDoc } from '@codemirror/merge';
import type { ClashAt, MergeNow } from './merge-undo.ts';
import { javascript } from '@codemirror/lang-javascript';
import { markdown } from '@codemirror/lang-markdown';
import { json } from '@codemirror/lang-json';
import { css } from '@codemirror/lang-css';
import { html } from '@codemirror/lang-html';
import { python } from '@codemirror/lang-python';
import { languageOf, loadLegacy, type Builtin } from './languages.ts';
import { codeSetup } from './editor-setup.ts';

const BUILTIN: Record<Builtin, () => Extension> = {
  javascript: () => javascript(), jsx: () => javascript({ jsx: true }), typescript: () => javascript({ typescript: true }),
  tsx: () => javascript({ typescript: true, jsx: true }), markdown: () => markdown(), json: () => json(), css: () => css(),
  html: () => html(), python: () => python(),
};

/**
 * The colouring of `path` in a compartment of its own: a language that comes with the
 * editor, at once; one of `@codemirror/legacy-modes`, a moment later, once its piece has loaded
 * (`later` hands the change to the editors still open). Without colours until then, and for good if
 * the piece cannot load.
 */
export function language(path: string, text: string): { ext: Extension; later: (apply: (fx: StateEffect<unknown>) => void) => void } {
  const slot = new Compartment();
  const lang = languageOf(path, text.slice(0, 200).split('\n', 1)[0]);
  if (lang && 'builtin' in lang) return { ext: slot.of(BUILTIN[lang.builtin]()), later: () => {} };
  if (!lang) return { ext: slot.of([]), later: () => {} };
  const loading = loadLegacy(lang.legacy);
  return { ext: slot.of([]), later: (apply) => { void loading.then((ext) => apply(slot.reconfigure(ext)), () => {}); } };
}

const theme = EditorView.theme({ '&': { height: '100%', fontSize: '13px' }, '.cm-scroller': { fontFamily: 'ui-monospace, Menlo, Consolas, monospace' } });

/** An editor in `parent`; `onChange` gets the text; `readOnly` for outside, closed or orphan sessions. */
/** Text meant to be read (notes, logs, documents, files without extension), not code. */
const PROSE = /(\.(txt|text|log|md|markdown|rst|adoc|csv|tsv)|(^|\/)[^./]+)$/i;

/**
 * `at`: a line (and column) to go to, from the chat; `spot`: where it stood when you
 * left its tab. `phrases`: CodeMirror's own words in the page's language («Ir a línea»).
 */
export function createEditor(parent: HTMLElement, path: string, text: string, opts: {
  readOnly: boolean; onChange: (t: string) => void; onSave: () => void; at?: { line: number; col?: number }; spot?: EditorSpot; phrases?: Record<string, string>;
}) {
  const lang = language(path, text);
  let open = true;
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: text,
      extensions: [
        // «Ir a línea» with Ctrl+G, as VS Code has it, also on the Mac (where ⌘G stays «find next»);
        // before the setup's keys, whose Mod-g is «find next» on Windows and Linux (F3 still is).
        Prec.high(keymap.of([{ key: 'Ctrl-g', run: gotoLine, preventDefault: true }])),
        ...(opts.phrases ? [EditorState.phrases.of(opts.phrases)] : []),
        codeSetup({ editable: !opts.readOnly }), theme, lang.ext,
        // Prose and logs read better wrapped at the width of the panel; code keeps its lines.
        ...(PROSE.test(path) ? [EditorView.lineWrapping] : []),
        EditorState.readOnly.of(opts.readOnly), EditorView.editable.of(!opts.readOnly),
        EditorView.updateListener.of((u) => { if (u.docChanged) opts.onChange(u.state.doc.toString()); }),
        EditorView.domEventHandlers({ keydown: (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); opts.onSave(); return true; } return false; } }),
      ],
    }),
  });
  /** Selects that line (or puts the cursor at its column) and brings it to the middle of the view. */
  const goTo = (line: number, col?: number) => {
    const sel = lineSelection(view.state.doc, line, col);
    view.dispatch({ selection: sel, effects: EditorView.scrollIntoView(sel.head, { y: 'center' }) });
    view.focus();
  };
  lang.later((fx) => { if (open) view.dispatch({ effects: fx }); });
  if (opts.at) goTo(opts.at.line, opts.at.col);
  else if (opts.spot) {
    const s = clampSpot(view.state.doc, opts.spot);
    view.dispatch({ selection: { anchor: s.anchor, head: s.head } });
    // Once it is laid out: the scroll of a box not yet measured is lost.
    requestAnimationFrame(() => { view.scrollDOM.scrollTop = s.top; });
  }
  return {
    setText: (t: string) => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: t } }),
    goTo,
    spot: (): EditorSpot => ({ anchor: view.state.selection.main.anchor, head: view.state.selection.main.head, top: view.scrollDOM.scrollTop }),
    destroy: () => { open = false; view.destroy(); },
  };
}

/** Changes view: before and after, side by side (spec 6 «Cambios»). */
export function createDiff(parent: HTMLElement, path: string, before: string, after: string) {
  const lang = language(path, after || before);
  let open = true;
  const ext = [codeSetup({ editable: false }), theme, lang.ext, EditorState.readOnly.of(true), EditorView.editable.of(false)];
  const view = new MergeView({ parent, a: { doc: before, extensions: ext }, b: { doc: after, extensions: ext } });
  lang.later((fx) => { if (open) { view.a.dispatch({ effects: fx }); view.b.dispatch({ effects: fx }); } });
  return { destroy: () => { open = false; view.destroy(); } };
}

const clashMark = Decoration.line({ class: 'cm-clash' });

/**
 * A clash is a stretch of your text that moves with it (`from === to`: a place, where you deleted
 * what they changed), and the stretch of their version it was made against (`theirs`, in the merge
 * view's original: «Lo mío» changes that one): it is yellow while any difference touches it, as the red block is and as git
 * does; by line it went away with nothing decided. And the yellow goes with the red: a decided clash
 * is kept, so ⌘Z bringing its red back brings its yellow back too.
 */
type Span = { from: number; to: number };
type Clash = Span & { theirs: Span | null };
type Clashes = { ranges: Clash[]; deco: DecorationSet };
export type ClashField = StateField<Clashes>;
type Chunk = { fromA: number; toA: number; fromB: number; toB: number };

/** Two stretches of their version share something: a point only counts strictly inside, or on an equal point. */
function meets(a: Span, b: Span): boolean {
  const pa = a.from === a.to, pb = b.from === b.to;
  if (pa && pb) return a.from === b.from;
  if (pa) return b.from < a.from && a.from < b.to;
  if (pb) return a.from < b.from && b.from < a.to;
  return a.from < b.to && b.from < a.to;
}

/**
 * A place at the end of a line is read as the start of the next one, where CodeMirror puts the
 * block of their lines (a deletion from the end of the line above leaves it there). Only places:
 * a stretch keeps its own edges.
 */
function probe(r: Clash, doc: Text): Clash {
  if (r.from !== r.to) return r;
  const line = doc.lineAt(r.from);
  if (r.from !== line.to || line.number === doc.lines) return r;
  const at = line.to + 1;
  return { ...r, from: at, to: at };
}

/**
 * Whether a clash still holds a difference. Lines of yours that overlap always do, and so does a
 * block of only their lines inside the stretch. A contact on an edge (such a block at the start or
 * end of the stretch, or any block at a place) counts only if that block is of this clash in their
 * version: a block of another difference that starts right where a decided clash does
 * shares nothing with it there.
 */
function open(clash: Clash, k: Chunk, doc: Text): boolean {
  const r = probe(clash, doc);
  const point = r.from === r.to, empty = k.fromB === k.toB;
  const overlaps = !point && !empty && r.from < k.toB && k.fromB < r.to;
  const inside = !point && empty && r.from < k.fromB && k.fromB < r.to;
  const onEdge = point ? k.fromB <= r.from && r.from <= k.toB : empty && (k.fromB === r.from || k.fromB === r.to);
  if (overlaps || inside) return true;
  return onEdge && (!r.theirs || meets(r.theirs, { from: k.fromA, to: k.toA }));
}

/** The lines a clash paints: those of it still a difference, or if none, the line where its difference is. */
function painted(state: EditorState, clash: Clash, chunks: readonly Chunk[]): { lines: number[]; any: boolean } {
  const r = probe(clash, state.doc);
  const ks = chunks.filter((k) => open(r, k, state.doc));
  if (!ks.length) return { lines: [], any: false };
  const lines: number[] = [];
  const last = state.doc.lineAt(Math.max(r.from, r.to - 1)).number;
  for (let n = state.doc.lineAt(r.from).number; n <= last; n++) {
    const at = state.doc.line(n).from;
    if (ks.some((k) => k.fromB <= at && at < k.toB)) lines.push(n);
  }
  if (lines.length) return { lines, any: true };
  return { lines: [state.doc.lineAt(r.from === r.to ? r.from : ks[0]!.fromB).number], any: false };
}

function clashDeco(state: EditorState, ranges: Clash[], chunks: readonly Chunk[] | undefined): DecorationSet {
  const lines = new Set<number>();
  for (const r of ranges) {
    // Without the merge view (never in Battuta), all its lines.
    if (!chunks) { for (let n = state.doc.lineAt(r.from).number; n <= state.doc.lineAt(Math.max(r.from, r.to - 1)).number; n++) lines.add(n); continue; }
    for (const n of painted(state, r, chunks).lines) lines.add(n);
  }
  const b = new RangeSetBuilder<Decoration>();
  for (const n of [...lines].sort((x, y) => x - y)) { const at = state.doc.line(n).from; b.add(at, at, clashMark); }
  return b.finish();
}

/**
 * The yellow of the places where both changed the same lines (`clashes`: lines of the document,
 * as `merge3` gives them, or as `clashLines` read them back with their side in their version).
 * Goes after the merge view, whose differences it reads.
 */
export function clashMarks(clashes: ClashAt[]): ClashField {
  return StateField.define<Clashes>({
    create: (state) => {
      const at = (n: number) => (n < state.doc.lines ? state.doc.line(n + 1).from : state.doc.length);
      const chunks = getChunks(state)?.chunks;
      // Their side may end past their version when its last line has no line break (CodeMirror's `toA`).
      const end = getOriginalDoc(state).length;
      const ranges = clashes.filter((c) => c.from <= state.doc.lines).map((c): Clash => {
        const r: Clash = { from: at(c.from), to: at(Math.max(c.from, c.to)), theirs: null };
        if (c.theirs !== undefined) return { ...r, theirs: c.theirs };
        // Their side of it: the blocks it touches now (git's rule keeps other differences a line away).
        const ks = chunks?.filter((k) => open(r, k, state.doc)) ?? [];
        return ks.length ? { ...r, theirs: { from: Math.min(...ks.map((k) => k.fromA)), to: Math.min(Math.max(...ks.map((k) => k.toA)), end) } } : r;
      });
      return { ranges, deco: clashDeco(state, ranges, chunks) };
    },
    update: (value, tr) => {
      if (!tr.docChanged && !tr.effects.length) return value;
      let ranges = value.ranges;
      if (tr.docChanged) {
        // A stretch does not take in a line typed above it; what replaces its start (a paste over
        // it, ⌘Z putting a deleted line back) is where it goes on. A place takes what is typed at
        // it: that is your side of the clash now (and ⌘Z of a deleted line fills it again).
        const deleted = (pos: number) => { let d = false; tr.changes.iterChangedRanges((fromA, toA) => { if (fromA <= pos && pos < toA) d = true; }); return d; };
        ranges = ranges.map((r) => {
          const point = r.from === r.to;
          const from = tr.changes.mapPos(r.from, point || deleted(r.from) ? -1 : 1);
          return { ...r, from, to: Math.max(from, tr.changes.mapPos(r.to, point ? 1 : -1)) };
        });
      }
      // «Lo mío» changes their version in the view: their side of each clash follows it.
      for (const e of tr.effects) if (e.is(updateOriginalDoc)) {
        const ch = e.value.changes;
        ranges = ranges.map((r) => { if (!r.theirs) return r; const from = ch.mapPos(r.theirs.from, 1); return { ...r, theirs: { from, to: Math.max(from, ch.mapPos(r.theirs.to, -1)) } }; });
      }
      // Not dropped once decided: the yellow goes with the red, and ⌘Z may bring the red back.
      return { ranges, deco: clashDeco(tr.state, ranges, getChunks(tr.state)?.chunks) };
    },
    provide: (f) => EditorView.decorations.from(f, (v) => v.deco),
  });
}

/** What the merge view shows now: its text, the clashes still yellow and their version as decided in it («Lo mío» changes that one). */
export function mergeNow(state: EditorState, field: ClashField): MergeNow {
  return { text: state.doc.toString(), clashes: clashLines(state, field), original: getOriginalDoc(state).toString() };
}

/**
 * The clashes still yellow, as lines of the document (the shape `merge3` gives), with their side
 * in their version, to open the view again as it is: what is painted, so a decided clash does not
 * come back and a stretch begun on the line break above is read from its yellow line.
 */
export function clashLines(state: EditorState, field: ClashField): ClashAt[] {
  const chunks = getChunks(state)?.chunks ?? [];
  const out: ClashAt[] = [];
  for (const r of state.field(field).ranges) {
    const p = painted(state, r, chunks);
    if (!p.lines.length) continue;
    const first = p.lines[0]! - 1;
    out.push(p.any ? { from: first, to: p.lines.at(-1)!, theirs: r.theirs } : { from: first, to: first, theirs: r.theirs });
  }
  return out;
}

/**
 * «Juntar» and «Ver su versión» (spec 6): one editor with your text, compared with their version
 * on disk. Each difference shows their lines above yours, with a button to keep yours and one to
 * take theirs. `clashes` (lines of `mine`) are where both changed the same lines: marked apart.
 * `original`: their version, or as «Lo mío» left it when Deshacer opens the view again.
 */
export function createMerge(parent: HTMLElement, path: string, original: string, mine: string, opts: {
  clashes: ClashAt[]; labels: { keep: string; take: string }; onChange: (t: string, left: number) => void; onSave: () => void;
}) {
  const clashes = clashMarks(opts.clashes);
  const button = (type: 'accept' | 'reject', action: (e: MouseEvent) => void) => {
    const el = document.createElement('button');
    el.type = 'button';
    el.className = `cm-merge-pick ${type === 'accept' ? 'keep' : 'take'}`;
    el.textContent = type === 'accept' ? opts.labels.keep : opts.labels.take;
    el.onmousedown = (e) => { e.preventDefault(); action(e); };
    // From the keyboard too (CodeMirror's own buttons act on mousedown only).
    el.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); action(e as unknown as MouseEvent); } };
    return el;
  };
  /** Differences still to decide: each one left shows as a chunk. */
  const left = (s: EditorState) => getChunks(s)?.chunks.length ?? 0;
  const lang = language(path, mine);
  let open = true;
  const view = new EditorView({
    parent,
    state: EditorState.create({
      doc: mine,
      extensions: [
        // Wrapped always: each difference keeps its buttons in sight, even on a phone.
        codeSetup({ editable: true }), theme, lang.ext, EditorView.lineWrapping,
        unifiedMergeView({ original, mergeControls: button, syntaxHighlightDeletions: false, collapseUnchanged: { margin: 3, minSize: 8 } }),
        clashes,
        EditorView.updateListener.of((u) => { if (u.docChanged || u.transactions.some((t) => t.effects.length)) opts.onChange(u.state.doc.toString(), left(u.state)); }),
        EditorView.domEventHandlers({ keydown: (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); opts.onSave(); return true; } return false; } }),
      ],
    }),
  });
  lang.later((fx) => { if (open) view.dispatch({ effects: fx }); });
  return { text: () => view.state.doc.toString(), left: () => left(view.state), now: () => mergeNow(view.state, clashes), destroy: () => { open = false; view.destroy(); } };
}
