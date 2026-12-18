import { afterEach, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { button, buttons, failure, fakeServer, settle, stateOf, text } from './web-dom.ts';
import { until } from './until.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { InstructionsFileView, InstructionsName, LinkUnread } from '../src/shared/instructions.ts';

/**
 * Instrucciones (web/src/panels/InstructionsPanel.tsx), drawn in jsdom against a fake
 * server holding the folder's AGENTS.md and CLAUDE.md: what each state shows and offers, what each
 * button writes, and what the person is told when another person or a session saves meanwhile.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer();
const { appState, t } = await import('../web/src/store.ts');
const { toast } = await import('../web/src/toast.ts');
const { confirmState, resetConfirms } = await import('../web/src/confirm.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { InstructionsPanel, forgetInstructionDrafts, keptInstructionPanels } = await import('../web/src/panels/InstructionsPanel.tsx');
const { SESSION_KEY } = await import('../web/src/boot.ts');

type OnDisk = { text: string | null; n: number; kind?: 'link'; unread?: LinkUnread };
/** The folder's two files: absent is not there. */
const disk = new Map<InstructionsName, OnDisk>();
/** The next double write fails on its second file, as a disk error would. */
let failSecond = false;
const tag = (f: OnDisk | undefined) => (f ? `e${f.n}` : null);
const viewOf = (name: InstructionsName): InstructionsFileView => {
  const f = disk.get(name);
  if (!f) return { name, kind: 'none', text: null, etag: null };
  if (f.kind === 'link') return f.unread ? { name, kind: 'link', text: null, etag: f.unread === 'not-text' ? tag(f) : null, unread: f.unread } : { name, kind: 'link', text: f.text, etag: tag(f) };
  return { name, kind: name === 'CLAUDE.md' && /^\s*@(\.\/)?AGENTS\.md\s*$/.test(f.text ?? '') ? 'imports' : 'file', text: f.text, etag: tag(f) };
};
const BASE = '/api/panel/project/p1';
/** A look the test holds back, to answer late: the next GET waits for it when set. */
let holdLook: Promise<void> | null = null;
server.routes[`GET ${BASE}/instructions`] = async () => { const snapshot = { writable: true, files: [viewOf('AGENTS.md'), viewOf('CLAUDE.md')] }; const wait = holdLook; holdLook = null; if (wait) await wait; return snapshot; };
const put = (name: InstructionsName, text: string) => { const f = disk.get(name); disk.set(name, { text, n: (f?.n ?? 0) + 1 }); return `e${disk.get(name)!.n}`; };
/** A save the test holds back, as a slow server: the next «Guardar» waits for it when set. */
let holdSave: Promise<void> | null = null;
server.routes[`POST ${BASE}/fs/file`] = async (c: { body: unknown }) => {
  const b = c.body as { path: InstructionsName; text: string; etag: string | null };
  const wait = holdSave;
  holdSave = null;
  if (wait) await wait;
  // As the server: no tag makes a new file only where there is none (409 `exists`, Files.write).
  if (b.etag === null && disk.has(b.path)) return failure(409, 'exists');
  if (tag(disk.get(b.path)) !== b.etag) return { conflict: true, etag: tag(disk.get(b.path)) ?? '' };
  return { etag: put(b.path, b.text) };
};
/** A write of one or both the test holds back, as a slow server. */
let holdWrite: Promise<void> | null = null;
server.routes[`POST ${BASE}/instructions`] = async (c: { body: unknown }) => {
  const held = holdWrite;
  holdWrite = null;
  if (held) await held;
  const { writes } = c.body as { writes: { name: InstructionsName; text: string; etag: string | null }[] };
  for (const w of writes) if (tag(disk.get(w.name)) !== w.etag || disk.get(w.name)?.kind === 'link') return { written: [], conflict: w.name };
  for (const w of writes) if (disk.has(w.name) && disk.get(w.name)!.text === null) return { written: [], unreadable: w.name };
  const written: InstructionsName[] = [];
  const etags: Partial<Record<InstructionsName, string>> = {};
  for (const [i, w] of writes.entries()) {
    if (i === 1 && failSecond) return { written, failed: w.name, etags };
    etags[w.name] = put(w.name, w.text);
    written.push(w.name);
  }
  return { written, etags };
};
server.routes[`POST ${BASE}/instructions/copy`] = (c: { body: unknown }) => {
  const b = c.body as { name: InstructionsName };
  const f = disk.get(b.name)!;
  disk.set(b.name, { text: f.unread ? '' : f.text, n: f.n + 1 });
  return { etag: 'x' };
};
const writes = () => server.calls.filter((c) => c.method === 'POST').map((c) => ({ path: c.path.slice(BASE.length), body: c.body }));

const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 4; i++) await act(async () => { await settle(); }); }
/**
 * The page with version control on (file names) or off (`plain`: the plain view), with OpenCode on
 * or not, in Spanish or English. The module decides, never the start: a plain page started with
 * developer tools, so the start is never what is tested.
 */
function setState(o: { plain?: boolean; opencode?: boolean; lang?: 'es' | 'en' } = {}) {
  const on = MODULES.map((m) => m.id).filter((m) => !(o.plain && (m === 'vcs' || m === 'worktrees')));
  appState.value = stateOf({ lang: o.lang ?? 'es', capabilities: { openLocal: true }, ...(o.opencode ? { opencode: { on: true, allowed: true, why: 'allowed' as const } } : {}), modules: { profile: o.plain ? 'custom' : 'development', start: 'development', on, ask: false } });
}
async function mount(writable = true) {
  await act(async () => { render(h(InstructionsPanel, { kind: 'project', id: 'p1', writable }), box); });
  await flush();
}
afterEach(async () => {
  await act(async () => { render(null, box); });
  disk.clear();
  server.calls.length = 0;
  failSecond = false;
  holdSave = null;
  holdWrite = null;
  forgetInstructionDrafts();
  toast.value = null;
  resetConfirms();
  setState();
});
setState();
const tr = () => t.value;
async function tick(ms: number) { for (let i = 0; i < ms / 1000; i++) { await act(async () => { mock.timers.tick(1000); }); await flush(); } }
async function click(root: ParentNode, label: string) { await act(async () => { button(root, label).click(); }); await flush(); }
/** The editor of a file, by its label. */
const editor = (label: string): HTMLTextAreaElement => {
  const l = Array.from(box.querySelectorAll('label')).find((x) => text(x) === label);
  assert.ok(l, `no editor labelled «${label}»`);
  return box.querySelector<HTMLTextAreaElement>(`#${l.getAttribute('for')}`)!;
};
const editors = () => Array.from(box.querySelectorAll('textarea'));
async function type(el: HTMLTextAreaElement, value: string) { await act(async () => { el.value = value; el.dispatchEvent(new window.Event('input', { bubbles: true })); }); await flush(); }
const alerts = () => Array.from(box.querySelectorAll('[role="alert"]')).map((a) => text(a));
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');

test('it speaks of the assistants the person has on: OpenCode off is never named as a reader', async () => {
  disk.set('AGENTS.md', { text: 'Reglas\n', n: 1 });
  await mount();
  assert.ok(text(box).includes(tr()('instructions.readBy', { names: 'Claude Code' })), text(box));
  assert.ok(!text(box).includes('OpenCode'), text(box));
});

test('only AGENTS.md: both assistants read it, one editor; Guardar and Ctrl+S save it with its tag', async () => {
  setState({ opencode: true });
  disk.set('AGENTS.md', { text: 'Reglas\n', n: 1 });
  await mount();
  assert.ok(text(box).includes(tr()('instructions.readBy', { names: 'Claude Code y OpenCode' })));
  assert.equal(editors().length, 1);
  assert.ok(editors()[0]!.classList.contains('instr-editor'), 'the long document editor keeps its own rule');
  assert.ok(!editors()[0]!.classList.contains('ds-textarea'), 'not a form TextArea: it grows without its cap');
  const ed = editor(tr()('instructions.editorLabel', { name: 'AGENTS.md' }));
  assert.equal(ed.value, 'Reglas\n');
  assert.equal(button(box, tr()('instructions.save')).disabled, true, 'nothing to save yet');
  await type(ed, 'Reglas nuevas\n');
  await click(box, tr()('instructions.save'));
  assert.deepEqual(writes(), [{ path: '/fs/file', body: { path: 'AGENTS.md', text: 'Reglas nuevas\n', etag: 'e1' } }]);
  // The keyboard: Ctrl+S in the editor.
  await type(editor(tr()('instructions.editorLabel', { name: 'AGENTS.md' })), 'Otra vez\n');
  await act(async () => { editor(tr()('instructions.editorLabel', { name: 'AGENTS.md' })).dispatchEvent(new window.KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true })); });
  await flush();
  assert.deepEqual(writes().at(-1), { path: '/fs/file', body: { path: 'AGENTS.md', text: 'Otra vez\n', etag: 'e2' } });
  assert.equal(disk.get('AGENTS.md')!.text, 'Otra vez\n');
});

test('only CLAUDE.md: it says so, and «Pasar a AGENTS.md» writes nothing until confirmed', async () => {
  disk.set('CLAUDE.md', { text: 'Usa tabuladores.\n', n: 3 });
  await mount();
  assert.ok(text(box).includes(tr()('instructions.ownOnly', { names: 'Claude Code' })));
  const offer = button(box, tr()('instructions.move'));
  offer.focus();
  await click(box, tr()('instructions.move'));
  const d = dialog()!;
  assert.ok(d, 'the confirmation opens');
  assert.equal(d.getAttribute('aria-modal'), 'true');
  // The dialog takes the focus in an effect, after it is drawn: waited for, not assumed.
  await until(() => d.contains(document.activeElement), 'focus goes into the dialog');
  assert.ok(text(d).includes(tr()('instructions.moveBody')) && text(d).includes(tr()('instructions.moveGit')), 'which files change, and that Git shows it');
  // Cancelled: nothing written, focus back where it was.
  await click(d, tr()('instructions.cancel'));
  assert.equal(dialog(), null);
  assert.deepEqual(writes(), []);
  // The dialog gives the focus back on the next timer (after the page drew what closing did): waited for, not assumed.
  await until(() => document.activeElement === button(box, tr()('instructions.move')), 'the focus back on the button');
  assert.equal(document.activeElement, button(box, tr()('instructions.move')));
  // Esc closes it too.
  await click(box, tr()('instructions.move'));
  await act(async () => { window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' })); });
  await flush();
  assert.equal(dialog(), null);
  assert.deepEqual(writes(), []);
  // Confirmed: AGENTS.md with the text, CLAUDE.md with the import.
  await click(box, tr()('instructions.move'));
  await click(dialog()!, tr()('instructions.move'));
  assert.deepEqual(writes(), [{ path: '/instructions', body: { writes: [{ name: 'AGENTS.md', text: 'Usa tabuladores.\n', etag: null }, { name: 'CLAUDE.md', text: '@AGENTS.md\n', etag: 'e3' }] } }]);
  assert.equal(toast.value?.text, tr()('instructions.moved'));
  // Now linked: one editor, AGENTS.md's.
  assert.ok(text(box).includes(tr()('instructions.linked', { own: 'CLAUDE.md', common: 'AGENTS.md' })));
  assert.equal(editors().length, 1);
  assert.equal(editor(tr()('instructions.editorLabel', { name: 'AGENTS.md' })).value, 'Usa tabuladores.\n');
});

test('the two with their own texts: who reads each, and «Pasar a AGENTS.md» shows both and lets the person choose', async () => {
  setState({ opencode: true });
  disk.set('CLAUDE.md', { text: 'De Claude\n', n: 1 });
  disk.set('AGENTS.md', { text: 'Común\n', n: 1 });
  await mount();
  assert.ok(text(box).includes(tr()('instructions.both')));
  assert.equal(editors().length, 2);
  const sections = Array.from(box.querySelectorAll('.instr-file')).map((s) => text(s));
  assert.ok(sections[0]!.includes(tr()('instructions.readBy', { names: 'Claude Code' })));
  assert.ok(sections[1]!.includes(tr()('instructions.readBy', { names: 'OpenCode' })));
  assert.ok(box.querySelector('.instr-files.two'), 'side by side on a wide screen');
  await click(box, tr()('instructions.move'));
  const d = dialog()!;
  assert.ok(text(d).includes('De Claude') && text(d).includes('Común'), 'both texts');
  const go = buttons(d).at(-1)!;
  assert.equal(go.disabled, true, 'nothing chosen for the person');
  const radios = d.querySelectorAll<HTMLInputElement>('input[type="radio"]');
  await act(async () => { radios[0]!.click(); });
  await flush();
  assert.equal(buttons(dialog()!).at(-1)!.disabled, false);
  await act(async () => { buttons(dialog()!).at(-1)!.click(); });
  await flush();
  assert.deepEqual(writes(), [{ path: '/instructions', body: { writes: [{ name: 'AGENTS.md', text: 'Común\n', etag: 'e1' }, { name: 'CLAUDE.md', text: '@AGENTS.md\n', etag: 'e1' }] } }]);
});

test('none: «Crear las instrucciones del proyecto» makes only AGENTS.md; one there meanwhile is said', async () => {
  await mount();
  assert.ok(text(box).includes(tr()('instructions.none')));
  assert.equal(editors().length, 0);
  await click(box, tr()('instructions.create'));
  assert.deepEqual(writes(), [{ path: '/instructions', body: { writes: [{ name: 'AGENTS.md', text: tr()('instructions.starter'), etag: null }] } }]);
  assert.deepEqual([...disk.keys()], ['AGENTS.md']);
  assert.equal(editors().length, 1);

  // Another view, and the file appears before the click: a conflict, said in an alert.
  await act(async () => { render(null, box); });
  disk.clear();
  await mount();
  disk.set('AGENTS.md', { text: 'de otro', n: 1 });
  await click(box, tr()('instructions.create'));
  assert.ok(alerts().includes(tr()('instructions.changedNothing', { name: 'AGENTS.md' })));
  assert.equal(disk.get('AGENTS.md')!.text, 'de otro');
});

test('a symbolic link: shown, never edited; who does not read it; «Sustituirlo por una copia» asks first', async () => {
  setState({ opencode: true });
  disk.set('AGENTS.md', { text: null, n: 1, kind: 'link', unread: 'outside' });
  disk.set('CLAUDE.md', { text: 'Propio\n', n: 1 });
  await mount();
  assert.ok(text(box).includes(tr()('instructions.link', { name: 'AGENTS.md' })));
  assert.ok(text(box).includes(tr()('instructions.linkNotRead', { names: 'OpenCode', name: 'AGENTS.md' })));
  assert.ok(text(box).includes(tr()('instructions.linkOutside')));
  assert.equal(editors().length, 1, 'only the plain file is edited');
  await click(box, tr()('instructions.copy'));
  assert.equal(confirmState.value?.body, tr()('instructions.copyBodyOutside', { name: 'AGENTS.md' }));
  assert.deepEqual(writes(), [], 'nothing until confirmed');
  await act(async () => { void confirmState.value!.onYes(); confirmState.value = null; });
  await flush();
  assert.deepEqual(writes(), [{ path: '/instructions/copy', body: { name: 'AGENTS.md', etag: null } }]);
  assert.equal(text(box).includes(tr()('instructions.link', { name: 'AGENTS.md' })), false, 'a plain file now');
});

test('another person saves: a clean editor follows; one with changes keeps them and says so in an alert', async () => {
  disk.set('AGENTS.md', { text: 'uno\n', n: 1 });
  await mount();
  const label = tr()('instructions.editorLabel', { name: 'AGENTS.md' });
  put('AGENTS.md', 'dos\n');
  await tick(3000);
  assert.equal(editor(label).value, 'dos\n', 'nothing typed: it follows');
  await type(editor(label), 'mío\n');
  put('AGENTS.md', 'tres\n');
  await tick(3000);
  assert.equal(editor(label).value, 'mío\n', 'what was typed stays');
  assert.ok(alerts().some((a) => a.startsWith(tr()('instructions.conflict', { name: 'AGENTS.md' }))), 'said in an alert');
  // Saving anyway: the server says it changed; nothing overwritten.
  await click(box, tr()('instructions.save'));
  assert.equal(disk.get('AGENTS.md')!.text, 'tres\n');
  await click(box, tr()('instructions.takeTheirs'));
  assert.equal(editor(label).value, 'tres\n');
  assert.equal(button(box, tr()('instructions.save')).disabled, true);
});

test('read only: the texts, no editing and no offers', async () => {
  disk.set('CLAUDE.md', { text: 'x', n: 1 });
  await mount(false);
  assert.ok(text(box).includes(tr()('instructions.readOnly')));
  assert.equal(editors()[0]!.readOnly, true);
  assert.equal(buttons(box).length, 0);
});

test('version control off: one editor, no assistant names; with only Claude Code, CLAUDE.md alone is edited and nothing offered', async () => {
  setState({ plain: true });
  const noEngine = () => assert.doesNotMatch(text(box), /claude|opencode|motor|engine/i);
  disk.set('CLAUDE.md', { text: 'Reglas\n', n: 1 });
  await mount();
  noEngine();
  assert.equal(buttons(box).some((b) => text(b) === tr()('instructions.moveOffice')), false, 'nothing to pass: the only assistant reads it');
  await type(editor(tr()('instructions.editorLabelOffice')), 'Más reglas\n');
  await click(box, tr()('instructions.save'));
  assert.deepEqual(writes(), [{ path: '/fs/file', body: { path: 'CLAUDE.md', text: 'Más reglas\n', etag: 'e1' } }]);
  // The others: only AGENTS.md, linked, none; and the two with the same text, one assistant: its file alone.
  for (const [files, n] of [[{ 'AGENTS.md': 'a' }, 1], [{ 'AGENTS.md': 'a', 'CLAUDE.md': '@AGENTS.md' }, 1], [{}, 0], [{ 'AGENTS.md': 'igual', 'CLAUDE.md': 'igual' }, 1]] as const) {
    await act(async () => { render(null, box); });
    disk.clear();
    server.calls.length = 0;
    for (const [k, v] of Object.entries(files)) disk.set(k as InstructionsName, { text: v, n: 1 });
    await mount();
    noEngine();
    assert.equal(editors().length, n, JSON.stringify(files));
  }
  await type(editor(tr()('instructions.editorLabelOffice')), 'cambio');
  await click(box, tr()('instructions.save'));
  assert.deepEqual(writes(), [{ path: '/fs/file', body: { path: 'CLAUDE.md', text: 'cambio', etag: 'e1' } }], 'with one assistant, only its own');
});

test('version control off, with both assistants: only CLAUDE.md offers to pass it; the same text in both is saved in both, checked first', async () => {
  setState({ plain: true, opencode: true });
  disk.set('CLAUDE.md', { text: 'Reglas\n', n: 1 });
  await mount();
  assert.ok(text(box).includes(tr()('instructions.ownOnlyOffice')));
  await click(box, tr()('instructions.moveOffice'));
  assert.doesNotMatch(text(dialog()), /claude|opencode|motor|engine/i);
  await click(dialog()!, tr()('instructions.cancel'));

  await act(async () => { render(null, box); });
  disk.clear();
  disk.set('CLAUDE.md', { text: 'igual', n: 1 });
  disk.set('AGENTS.md', { text: 'igual', n: 4 });
  await mount();
  assert.doesNotMatch(text(box), /claude|opencode|motor|engine/i);
  assert.equal(editors().length, 1);
  server.calls.length = 0;
  await type(editor(tr()('instructions.editorLabelOffice')), 'nuevo');
  await click(box, tr()('instructions.save'));
  assert.deepEqual(writes(), [{ path: '/instructions', body: { writes: [{ name: 'AGENTS.md', text: 'nuevo', etag: 'e4' }, { name: 'CLAUDE.md', text: 'nuevo', etag: 'e1' }] } }]);
  assert.deepEqual([disk.get('AGENTS.md')!.text, disk.get('CLAUDE.md')!.text], ['nuevo', 'nuevo']);

  // One of the two changed since: a conflict, nothing written.
  put('CLAUDE.md', 'nuevo');
  await type(editor(tr()('instructions.editorLabelOffice')), 'otro');
  await click(box, tr()('instructions.save'));
  assert.ok(alerts().includes(tr()('instructions.conflictOffice')));
  assert.deepEqual([disk.get('AGENTS.md')!.text, disk.get('CLAUDE.md')!.text], ['nuevo', 'nuevo']);

  // The second write fails: the alert says which one was written, and the two are shown apart.
  await act(async () => { render(null, box); });
  failSecond = true;
  await mount();
  // The text left with its conflict comes back with the tab; the new version first.
  assert.equal(editor(tr()('instructions.editorLabelOffice')).value, 'otro');
  await click(box, tr()('instructions.takeTheirs'));
  await type(editor(tr()('instructions.editorLabelOffice')), 'tercero');
  await click(box, tr()('instructions.save'));
  assert.ok(alerts().includes(tr()('instructions.partial', { written: 'AGENTS.md', failed: 'CLAUDE.md' })));
  assert.equal(editors().length, 2, 'different now: both files shown');
});

test('in English too', async () => {
  setState({ lang: 'en' });
  disk.set('CLAUDE.md', { text: 'x', n: 1 });
  await mount();
  assert.ok(text(box).includes('Only Claude Code reads these instructions.'));
  assert.ok(button(box, 'Move to AGENTS.md'));
  assert.ok(editor('Text of CLAUDE.md'));
});

/** The section of one file, by its heading. */
const sectionOf = (name: string) => Array.from(box.querySelectorAll<HTMLElement>('.instr-file')).find((s) => text(s.querySelector('.instr-name')) === name)!;
/** What «Copiar» put on the clipboard. */
const copied: string[] = [];
Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s: string) => { copied.push(s); } }, configurable: true });

test('version control on, with two files: saving one never makes the other look changed, and both drafts stay', async () => {
  disk.set('CLAUDE.md', { text: 'c\n', n: 1 });
  disk.set('AGENTS.md', { text: 'a\n', n: 1 });
  await mount();
  await type(editor(tr()('instructions.editorLabel', { name: 'CLAUDE.md' })), 'c mío\n');
  await type(editor(tr()('instructions.editorLabel', { name: 'AGENTS.md' })), 'a mío\n');
  await click(sectionOf('CLAUDE.md'), tr()('instructions.save'));
  await tick(3000);
  assert.deepEqual(alerts(), [], 'nobody touched AGENTS.md');
  assert.equal(disk.get('CLAUDE.md')!.text, 'c mío\n');
  assert.equal(editor(tr()('instructions.editorLabel', { name: 'AGENTS.md' })).value, 'a mío\n');
  assert.equal(button(sectionOf('AGENTS.md'), tr()('instructions.save')).disabled, false, 'still to save');
});

test('another person passes the file to AGENTS.md while you type in CLAUDE.md: your text stays on screen, with a way to copy or discard it', async () => {
  disk.set('CLAUDE.md', { text: 'Usa tabuladores.\n', n: 1 });
  await mount();
  const label = tr()('instructions.editorLabel', { name: 'CLAUDE.md' });
  await type(editor(label), 'Usa tabuladores y punto y coma.\n');
  disk.set('AGENTS.md', { text: 'Usa tabuladores.\n', n: 1 });
  put('CLAUDE.md', '@AGENTS.md\n');
  await tick(3000);
  assert.equal(editor(label).value, 'Usa tabuladores y punto y coma.\n', 'never hidden');
  assert.ok(alerts().some((a) => a.startsWith(tr()('instructions.kept', { name: 'CLAUDE.md' }))));
  await click(sectionOf('CLAUDE.md'), tr()('instructions.copyText'));
  assert.deepEqual(copied.splice(0), ['Usa tabuladores y punto y coma.\n']);
  assert.equal(buttons(sectionOf('CLAUDE.md')).some((b) => text(b) === tr()('instructions.save')), false, 'no save over the new file');
  await tick(3000);
  assert.equal(editor(label).value, 'Usa tabuladores y punto y coma.\n', 'still there on the next look');
  // Discarded on purpose: the file as it is now, linked.
  await click(sectionOf('CLAUDE.md'), tr()('instructions.discard'));
  assert.equal(sectionOf('CLAUDE.md'), undefined);
  assert.ok(text(box).includes(tr()('instructions.linked', { own: 'CLAUDE.md', common: 'AGENTS.md' })));
});

test('the file is deleted or becomes a link while you type: the text stays, saved as a new file where it can be, or discarded', async () => {
  disk.set('AGENTS.md', { text: 'uno\n', n: 1 });
  await mount();
  const label = tr()('instructions.editorLabel', { name: 'AGENTS.md' });
  await type(editor(label), 'mío\n');
  disk.delete('AGENTS.md');
  await tick(3000);
  assert.equal(editor(label).value, 'mío\n');
  assert.ok(alerts().some((a) => a.startsWith(tr()('instructions.kept', { name: 'AGENTS.md' }))));
  await click(sectionOf('AGENTS.md'), tr()('instructions.saveNew'));
  assert.deepEqual(writes().at(-1), { path: '/fs/file', body: { path: 'AGENTS.md', text: 'mío\n', etag: null } });
  assert.deepEqual(alerts(), []);
  assert.equal(editor(label).value, 'mío\n');

  await type(editor(label), 'mío otra vez\n');
  disk.set('AGENTS.md', { text: 'enlazado\n', n: 9, kind: 'link' });
  await tick(3000);
  assert.equal(editor(label).value, 'mío otra vez\n', 'a link now: the text is still here');
  assert.equal(buttons(sectionOf('AGENTS.md')).some((b) => text(b) === tr()('instructions.saveNew')), false, 'never through a link');
  await click(sectionOf('AGENTS.md'), tr()('instructions.discard'));
  assert.equal(editors().length, 0);
  assert.ok(text(box).includes(tr()('instructions.link', { name: 'AGENTS.md' })));
});

test('a file that cannot be read is never passed to AGENTS.md', async () => {
  disk.set('CLAUDE.md', { text: null, n: 1 });
  await mount();
  assert.ok(text(box).includes(tr()('instructions.notText', { name: 'CLAUDE.md' })));
  assert.equal(buttons(box).some((b) => text(b) === tr()('instructions.move')), false);
  await act(async () => { render(null, box); });
  disk.set('AGENTS.md', { text: 'a\n', n: 1 });
  await mount();
  assert.equal(buttons(box).some((b) => text(b) === tr()('instructions.move')), false, 'two files, one unreadable: nothing offered');
});

test('a link says why its text is not shown; one to a folder or to a binary file offers no copy', async () => {
  const cases: [LinkUnread, string, string | null][] = [
    ['outside', 'linkOutside', 'copyBodyOutside'], ['missing', 'linkMissing', 'copyBodyMissing'], ['forbidden', 'linkForbidden', 'copyBodyForbidden'],
    ['folder', 'linkFolder', null], ['not-text', 'linkNotText', null],
  ];
  for (const [unread, said, body] of cases) {
    await act(async () => { render(null, box); });
    disk.clear();
    resetConfirms();
    disk.set('AGENTS.md', { text: null, n: 1, kind: 'link', unread });
    await mount();
    const s = sectionOf('AGENTS.md');
    assert.ok(text(s).includes(tr()(`instructions.${said}` as 'instructions.linkOutside')), unread);
    if (body === null) {
      assert.equal(buttons(s).length, 0, `${unread}: no copy`);
      assert.ok(text(s).includes(tr()('instructions.linkNoCopy')), unread);
    } else {
      await click(s, tr()('instructions.copy'));
      assert.equal(confirmState.value?.body, tr()(`instructions.${body}` as 'instructions.copyBodyOutside', { name: 'AGENTS.md' }), unread);
    }
  }
});

test('the dialog: short names for the choices, previews reachable, Tab kept inside from anywhere, focus back somewhere that exists', async () => {
  disk.set('CLAUDE.md', { text: 'De Claude\n', n: 1 });
  disk.set('AGENTS.md', { text: 'Común\n', n: 1 });
  await mount();
  await click(box, tr()('instructions.move'));
  const d = dialog()!;
  const radios = Array.from(d.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
  assert.deepEqual(radios.map((r) => text(r.closest('label'))), [tr()('instructions.keep', { name: 'AGENTS.md' }), tr()('instructions.keep', { name: 'CLAUDE.md' })]);
  const pres = Array.from(d.querySelectorAll('pre'));
  for (const p of pres) {
    assert.equal(p.closest('label'), null, 'a preview is not part of the name');
    assert.equal(p.getAttribute('tabindex'), '0');
    assert.ok(p.getAttribute('aria-label'));
  }
  const tab = async (shift = false) => { await act(async () => { window.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', shiftKey: shift })); }); await flush(); };
  radios[1]!.focus();
  await tab(true);
  assert.ok(d.contains(document.activeElement), 'Shift+Tab from the second radio stays inside');
  const cancel = button(d, tr()('instructions.cancel'));
  const x = d.querySelector<HTMLElement>('.ds-dialog-head button')!;
  cancel.focus();
  await tab();
  assert.equal(document.activeElement, x, 'past the last one, back to the first');
  await tab(true);
  assert.equal(document.activeElement, cancel);
  (document.activeElement as HTMLElement).blur();
  await tab();
  assert.ok(d.contains(document.activeElement), 'from outside, back in');
  // Done: the button that opened it is gone, so focus goes to the tab's heading.
  await act(async () => { radios[0]!.click(); });
  await flush();
  await act(async () => { buttons(dialog()!).at(-1)!.click(); });
  await flush();
  assert.equal(dialog(), null);
  await until(() => document.activeElement === box.querySelector('h2'), 'the focus on the heading');
  assert.equal(document.activeElement, box.querySelector('h2'));
});

test('a late answer never overwrites a newer one', async () => {
  disk.set('AGENTS.md', { text: 'uno\n', n: 1 });
  await mount();
  let release!: () => void;
  holdLook = new Promise<void>((r) => { release = r; });
  await tick(3000);
  put('AGENTS.md', 'dos\n');
  await tick(3000);
  const label = tr()('instructions.editorLabel', { name: 'AGENTS.md' });
  assert.equal(editor(label).value, 'dos\n');
  await act(async () => { release(); });
  await flush();
  assert.equal(editor(label).value, 'dos\n', 'the old answer is dropped');
});

test('typing while a save is on its way: what was typed after stays, still to save; a conflict keeps it too', async () => {
  disk.set('AGENTS.md', { text: 'a\n', n: 1 });
  await mount();
  const label = tr()('instructions.editorLabel', { name: 'AGENTS.md' });
  await type(editor(label), 'a1\n');
  let release!: () => void;
  holdSave = new Promise<void>((r) => { release = r; });
  await click(box, tr()('instructions.save'));
  await type(editor(label), 'a1\na2\n');
  await act(async () => { release(); });
  await flush();
  assert.equal(disk.get('AGENTS.md')!.text, 'a1\n');
  assert.equal(editor(label).value, 'a1\na2\n', 'never back to what was sent');
  assert.equal(button(box, tr()('instructions.save')).disabled, false, 'the rest is still to save');
  await tick(3000);
  assert.deepEqual(alerts(), [], 'no false conflict: the tag is the one saved');
  // The answer is a conflict: the text typed meanwhile stays.
  holdSave = new Promise<void>((r) => { release = r; });
  await click(box, tr()('instructions.save'));
  await type(editor(label), 'a1\na2\na3\n');
  put('AGENTS.md', 'de otro\n');
  await act(async () => { release(); });
  await flush();
  assert.equal(editor(label).value, 'a1\na2\na3\n');
  assert.equal(disk.get('AGENTS.md')!.text, 'de otro\n');
  assert.ok(alerts().some((a) => a.startsWith(tr()('instructions.conflict', { name: 'AGENTS.md' }))));
});

test('leaving the tab and coming back: the drafts are there, with their conflict', async () => {
  disk.set('AGENTS.md', { text: 'a\n', n: 1 });
  await mount();
  const label = tr()('instructions.editorLabel', { name: 'AGENTS.md' });
  await type(editor(label), 'mío\n');
  await act(async () => { render(null, box); });
  put('AGENTS.md', 'de otro\n');
  await mount();
  assert.equal(editor(label).value, 'mío\n');
  assert.equal(button(box, tr()('instructions.save')).disabled, false);
  assert.ok(alerts().some((a) => a.startsWith(tr()('instructions.conflict', { name: 'AGENTS.md' }))), 'changed meanwhile: said');
  // Another panel, with an AGENTS.md of its own, does not get them.
  server.routes['GET /api/panel/session/otra/instructions'] = { writable: true, files: [{ name: 'AGENTS.md', kind: 'file', text: 'de la otra\n', etag: 'o1' }, { name: 'CLAUDE.md', kind: 'none', text: null, etag: null }] };
  await act(async () => { render(h(InstructionsPanel, { key: 'otra', kind: 'session', id: 'otra', writable: true }), box); });
  await flush();
  assert.equal(editor(label).value, 'de la otra\n');
  assert.deepEqual(alerts(), []);
  assert.equal(button(box, tr()('instructions.save')).disabled, true, 'nothing of the other panel to save');
});

test('a keystroke followed at once by leaving the tab is kept; the map lets go of a panel with nothing to keep', async () => {
  disk.set('AGENTS.md', { text: 'a\n', n: 1 });
  await mount();
  const label = tr()('instructions.editorLabel', { name: 'AGENTS.md' });
  await act(async () => {
    const ed = editor(label);
    ed.value = 'tecla\n';
    ed.dispatchEvent(new window.Event('input', { bubbles: true }));
    render(null, box);
  });
  assert.deepEqual(keptInstructionPanels(), ['project:p1']);
  await mount();
  assert.equal(editor(label).value, 'tecla\n');
  // Saved: nothing left to keep for it.
  await click(box, tr()('instructions.save'));
  assert.deepEqual(keptInstructionPanels(), []);
  // Discarded: the same.
  await type(editor(label), 'otra vez\n');
  disk.delete('AGENTS.md');
  await tick(3000);
  assert.deepEqual(keptInstructionPanels(), ['project:p1']);
  await click(sectionOf('AGENTS.md'), tr()('instructions.discard'));
  assert.deepEqual(keptInstructionPanels(), []);
});

test('another person signs in on this page: they never see the drafts of the one before', async () => {
  localStorage.setItem(SESSION_KEY, 'sesion-de-ana');
  disk.set('AGENTS.md', { text: 'a\n', n: 1 });
  await mount();
  const label = tr()('instructions.editorLabel', { name: 'AGENTS.md' });
  await type(editor(label), 'borrador de Ana\n');
  await act(async () => { render(null, box); });
  localStorage.setItem(SESSION_KEY, 'sesion-de-luis');
  await mount();
  assert.equal(editor(label).value, 'a\n');
  assert.deepEqual(keptInstructionPanels(), []);
  localStorage.removeItem(SESSION_KEY);
});

test('typing while «Pasar a AGENTS.md» is on its way: the text survives, with a notice', async () => {
  disk.set('CLAUDE.md', { text: 'Reglas\n', n: 1 });
  await mount();
  let release!: () => void;
  holdWrite = new Promise<void>((r) => { release = r; });
  await click(box, tr()('instructions.move'));
  await click(dialog()!, tr()('instructions.move'));
  const label = tr()('instructions.editorLabel', { name: 'CLAUDE.md' });
  await type(editor(label), 'Reglas y más\n');
  await act(async () => { release(); });
  await flush();
  assert.equal(disk.get('CLAUDE.md')!.text, '@AGENTS.md\n', 'the move was done');
  assert.equal(editor(label).value, 'Reglas y más\n', 'what was typed meanwhile stays');
  assert.ok(alerts().some((a) => a.startsWith(tr()('instructions.kept', { name: 'CLAUDE.md' }))));
});

test('«Pasar a AGENTS.md» waits while there is text to save or discard, and clears only the drafts of what it wrote', async () => {
  disk.set('CLAUDE.md', { text: 'Reglas\n', n: 1 });
  await mount();
  const label = tr()('instructions.editorLabel', { name: 'CLAUDE.md' });
  await type(editor(label), 'Reglas nuevas\n');
  assert.equal(button(box, tr()('instructions.move')).disabled, true);
  assert.ok(text(box).includes(tr()('instructions.moveBlocked')));
  await click(box, tr()('instructions.save'));
  assert.equal(button(box, tr()('instructions.move')).disabled, false);
  assert.equal(text(box).includes(tr()('instructions.moveBlocked')), false);
  await click(box, tr()('instructions.move'));
  await click(dialog()!, tr()('instructions.move'));
  assert.deepEqual(writes().at(-1)!.body, { writes: [{ name: 'AGENTS.md', text: 'Reglas nuevas\n', etag: null }, { name: 'CLAUDE.md', text: '@AGENTS.md\n', etag: 'e2' }] });
  assert.equal(editor(tr()('instructions.editorLabel', { name: 'AGENTS.md' })).value, 'Reglas nuevas\n');
});

test('version control off: typing right after a save of both never raises a false conflict; the next save uses the new tags', async () => {
  setState({ plain: true, opencode: true });
  disk.set('CLAUDE.md', { text: 'igual', n: 1 });
  disk.set('AGENTS.md', { text: 'igual', n: 4 });
  await mount();
  const label = tr()('instructions.editorLabelOffice');
  await type(editor(label), 'uno');
  let release!: () => void;
  holdLook = new Promise<void>((r) => { release = r; });
  await click(box, tr()('instructions.save'));
  // The look after the save is slow: the person types before it comes.
  await type(editor(label), 'uno y dos');
  await act(async () => { release(); });
  await flush();
  await tick(3000);
  assert.deepEqual(alerts(), []);
  server.calls.length = 0;
  await click(box, tr()('instructions.save'));
  assert.deepEqual(writes(), [{ path: '/instructions', body: { writes: [{ name: 'AGENTS.md', text: 'uno y dos', etag: 'e5' }, { name: 'CLAUDE.md', text: 'uno y dos', etag: 'e2' }] } }]);
});

test('«Guardar como fichero nuevo» onto a name taken meanwhile: said as a change, the text kept', async () => {
  disk.set('AGENTS.md', { text: 'uno\n', n: 1 });
  await mount();
  const label = tr()('instructions.editorLabel', { name: 'AGENTS.md' });
  await type(editor(label), 'mío\n');
  disk.delete('AGENTS.md');
  await tick(3000);
  disk.set('AGENTS.md', { text: 'de otro\n', n: 1 });
  await click(sectionOf('AGENTS.md'), tr()('instructions.saveNew'));
  assert.ok(alerts().includes(tr()('instructions.changedNothing', { name: 'AGENTS.md' })));
  assert.equal(editor(label).value, 'mío\n');
  assert.equal(disk.get('AGENTS.md')!.text, 'de otro\n');
});

test('a draft whose panel turns read only (the session closed) can still be copied', async () => {
  disk.set('AGENTS.md', { text: 'a\n', n: 1 });
  await mount();
  await type(editor(tr()('instructions.editorLabel', { name: 'AGENTS.md' })), 'mío\n');
  await act(async () => { render(h(InstructionsPanel, { kind: 'project', id: 'p1', writable: false }), box); });
  await flush();
  await click(box, tr()('instructions.copyText'));
  assert.deepEqual(copied.splice(0), ['mío\n']);
});

test('on the phone, one column', async () => {
  const css = await readFile(new URL('../web/styles/instructions.css', import.meta.url), 'utf8');
  const phone = /@media \(max-width: 720px\) \{([\s\S]*?)\n\}/.exec(css)?.[1] ?? '';
  assert.match(phone, /\.instr-files\.two \{ grid-template-columns: minmax\(0, 1fr\); \}/);
});
