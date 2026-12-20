import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, settle, nextFrame, text, failure, EMPTY_STATE_ROUTES, type Call } from './web-dom.ts';
import { until } from './until.ts';
import { readFile } from 'node:fs/promises';
import type { TaskDetailView, TaskEventView, TaskGroup, TaskView } from '../src/shared/tasks.ts';

// The history and the dated file name use the page's local day: this file runs in its own process.
process.env.TZ = 'Europe/Madrid';

let rows: TaskView[] = [];
let events: TaskEventView[] = [];
let slices: TaskView[] = [];
let n = 0;
let wordBytes = new Uint8Array([0x50, 0x4b, 3, 4]);
const aTask = (b: { text: string; group?: TaskGroup; id?: string; over?: Partial<TaskView> }): TaskView => ({
  id: b.id ?? `task-${++n}-0000`, text: b.text, group: b.group ?? 'unsorted', stage: 'backlog',
  done: false, doneAt: null, placedAt: n, createdAt: n,
  project: null, assistant: null, model: null, brief: null, criteria: null, sessionId: null, originSessionId: null,
  createdBySession: false, parentId: null, delivery: null, startError: null, session: null, sessionMissing: false, hasHistory: false,
  ...b.over,
});
const detailOf = (task: TaskView): TaskDetailView => ({
  task,
  events,
  slices: slices.filter((s) => s.parentId === task.id),
  parent: task.parentId ? rows.find((x) => x.id === task.parentId) ?? null : null,
});
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/tasks': () => {
    const open = rows.filter((t) => t.stage !== 'done' && t.stage !== 'discarded');
    const done = rows.filter((t) => t.stage === 'done');
    const discarded = rows.filter((t) => t.stage === 'discarded');
    return { open, done, doneCount: done.length, discarded };
  },
  'GET /api/tasks/*': (c: Call) => {
    const [, , , id, what] = c.path.split('/');
    if (what === 'export') {
      if (c.query.get('to') !== 'docx') return failure(400, 'invalid');
      return new Response(wordBytes, { status: 200, headers: { 'content-type': 'application/octet-stream' } });
    }
    const task = rows.find((x) => x.id === id);
    if (!task) return failure(404, 'not-found');
    return detailOf(task);
  },
  'POST /api/ui': () => undefined,
});

const { appState, routeId } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { TasksScreen } = await import('../web/src/screens/TasksScreen.tsx');
const { resetTaskList } = await import('../web/src/tasks.ts');
const { toast } = await import('../web/src/toast.ts');

const made: Blob[] = [];
const saved: string[] = [];
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
const realClick = HTMLAnchorElement.prototype.click;
URL.createObjectURL = ((blob: Blob) => { made.push(blob); return `blob:test-${made.length}`; }) as typeof URL.createObjectURL;
URL.revokeObjectURL = (() => {}) as typeof URL.revokeObjectURL;
HTMLAnchorElement.prototype.click = function click(this: HTMLAnchorElement) { saved.push(this.download); };
afterEach(() => {
  made.length = 0;
  saved.length = 0;
  toast.value = null;
  server.calls.length = 0;
});
process.on('exit', () => {
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
  HTMLAnchorElement.prototype.click = realClick;
});

const toastText = (): string | undefined => toast.value?.text;
const today = (): string => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

async function mount(lang: 'es' | 'en' = 'es', profile: 'office' | 'development' = 'development') {
  appState.value = stateOf({ lang, modules: { profile, start: profile, on: ['tasks'], ask: false } });
  resetTaskList();
  routeId.value = null;
  history.replaceState(null, '', '#/tasks');
  const box = document.createElement('div');
  document.body.append(box);
  await act(() => { render(h(TasksScreen, {}), box); });
  await settle();
  await nextFrame();
  return { box, unmount: async () => { await act(() => { render(null, box); }); box.remove(); } };
}

const page = (): HTMLElement | null => document.querySelector<HTMLElement>('.bt-task-page');
const openTask = async (box: Element, title: string): Promise<HTMLElement> => {
  const find = () => [...box.querySelectorAll<HTMLTableRowElement>('.tk-table-row')].find((x) => text(x.querySelector('.tk-text')) === title);
  let tr = find();
  if (!tr) {
    const fold = box.querySelector<HTMLButtonElement>('.tk-discarded-toggle');
    if (fold) {
      await act(() => { fold.click(); });
      await settle();
      tr = find();
    }
  }
  assert.ok(tr, `the row «${title}»`);
  await act(() => { tr.querySelector<HTMLButtonElement>('.tk-open')!.click(); });
  await until(async () => { await settle(); await nextFrame(); return !!page(); }, 'the task page');
  return page()!;
};
const trigger = (dialog: Element): HTMLElement => dialog.querySelector<HTMLElement>('.bt-task-actions .ds-action-trigger')!;
const menuItems = (dialog: Element): HTMLButtonElement[] => [...dialog.querySelectorAll<HTMLButtonElement>('.bt-task-more [role="menuitem"]')];
const openMenu = async (dialog: Element) => {
  await act(() => { trigger(dialog).click(); });
  await until(() => menuItems(dialog).length > 0, 'the task actions menu');
  return menuItems(dialog);
};
const clickMenu = async (dialog: Element, label: string) => {
  const items = await openMenu(dialog);
  const item = items.find((b) => text(b) === label);
  assert.ok(item, `menu item «${label}» in: ${items.map(text).join(' | ')}`);
  await act(() => { item!.click(); });
  await settle();
};

test('Oficina, es: «Exportar» in «···» downloads the task as Markdown with the dated, safe file name; «Exportar a Word» is the next option', async () => {
  const id = 'task-export-1';
  rows = [aTask({ id, text: '¿Revisar "contrato" / año?', over: {
    stage: 'review', done: false, project: '/proyecto', isParent: true, sliceCount: 2, slicesDone: 1,
    brief: 'El **encargo** con detalle', criteria: '- [ ] Cifra firmada',
    delivery: { summary: 'Listo para revisar', at: 1, files: [{ id: 'f1', sessionId: 's1', path: '/proyecto/informe.md', name: 'informe.md', caption: 'El informe' }] },
  } })];
  slices = [
    aTask({ id: 'slice-1', text: 'Primer paso', over: { parentId: id, stage: 'done', done: true, project: '/proyecto' } }),
    aTask({ id: 'slice-2', text: 'Segundo paso', over: { parentId: id, stage: 'running', project: '/proyecto' } }),
  ];
  events = [{
    id: 'e1', action: 'delivered', at: Date.UTC(2026, 11, 20, 7, 15), note: 'Con las cifras', actor: { kind: 'session', id: 's1' },
  }];
  const { box, unmount } = await mount('es', 'office');
  try {
    const dialog = await openTask(box, '¿Revisar "contrato" / año?');
    const items = await openMenu(dialog);
    const labels = items.map(text);
    const at = labels.indexOf('Exportar');
    assert.ok(at >= 0, labels.join(' | '));
    assert.equal(labels[at + 1], 'Exportar a Word', 'the Word option follows «Exportar»');

    await act(() => { items[at]!.click(); });
    await until(() => saved.length === 1, 'the Markdown download');
    const name = saved[0]!;
    assert.equal(name, `tarea-revisar-contrato-ano-${today()}.md`);
    const md = await made.at(-1)!.text();
    for (const bit of [
      '# ¿Revisar "contrato" / año?', '- **Etapa:** En revisión', '- **Proyecto:** /proyecto',
      '## Encargo', 'El **encargo** con detalle', '## Criterio de aceptación', '- [ ] Cifra firmada',
      '## Entrega', 'Listo para revisar', '- informe.md — El informe',
      '## Subtareas (2)', '- **Hecha** — Primer paso', '- **En marcha** — Segundo paso',
      '## Historial', '2026-12-20 08:15 · Entregada · la sesión · Con las cifras',
    ]) assert.ok(md.includes(bit), `Markdown includes ${JSON.stringify(bit)}:\n${md}`);
    assert.equal(md.includes('/proyecto/informe.md'), false, 'the delivered file never shows its path');
    assert.equal(md.includes('UTC'), false, 'the history is local time, never UTC');
    assert.equal(toastText(), `«${name}» descargado.`);
  } finally {
    await unmount();
  }
});

test('es and en: a Word task download asks the server for docx in the page language and saves the Word file name', async () => {
  for (const [lang, labels, file] of [['es', ['Exportar', 'Exportar a Word'], 'tarea-prepara-el-informe'], ['en', ['Export', 'Export to Word'], 'task-prepara-el-informe']] as const) {
    const id = `task-word-${lang}`;
    rows = [aTask({ id, text: 'Prepara el informe', over: { project: '/proyecto', brief: 'El encargo', criteria: 'Uno' } })];
    slices = [];
    events = [];
    server.calls.length = 0; made.length = 0; saved.length = 0; toast.value = null;
    const { box, unmount } = await mount(lang, 'development');
    try {
      const dialog = await openTask(box, 'Prepara el informe');
      const items = await openMenu(dialog);
      assert.deepEqual(items.map(text).filter((x) => /Export/.test(x)), labels);
      const wordItem = items.find((b) => text(b) === labels[1])!;
      await act(() => { wordItem.click(); });
      await until(() => saved.length === 1, 'the Word download');
      const call = server.to(`GET /api/tasks/${id}/export`).at(-1)!;
      assert.equal(call.query.get('to'), 'docx');
      assert.equal(call.query.get('lang'), lang);
      assert.equal(call.query.get('tz'), Intl.DateTimeFormat().resolvedOptions().timeZone, 'the page sends its time zone for the Word history');
      assert.equal(saved[0], `${file}-${today()}.docx`, 'the file name speaks the page language');
      assert.equal(toastText(), lang === 'es' ? `«${saved[0]!}» descargado.` : `“${saved[0]!}” downloaded.`);
    } finally {
      await unmount();
    }
  }
});

test('es and en: a discarded task without brief still has the export menu; no brief and stage read in the downloaded Markdown', async () => {
  for (const [lang, title, labels, expected] of [
    ['es', 'Una tarea descartada', ['Exportar', 'Exportar a Word'], { stage: 'Descartada', file: 'tarea-una-tarea-descartada', msg: 'descargado' }],
    ['en', 'A discarded task', ['Export', 'Export to Word'], { stage: 'Discarded', file: 'task-a-discarded-task', msg: 'downloaded' }],
  ] as const) {
    const id = `task-discarded-${lang}`;
    rows = [aTask({ id, text: title, over: { stage: 'discarded', done: false, project: null, brief: null } })];
    slices = []; events = []; saved.length = 0; made.length = 0; toast.value = null;
    const { box, unmount } = await mount(lang, 'office');
    try {
      const dialog = await openTask(box, title);
      const items = await openMenu(dialog);
      assert.deepEqual(items.map(text).filter((x) => /Export/.test(x)), labels, 'the menu exists even with no other action');
      await act(() => { items.find((b) => text(b) === labels[0])!.click(); });
      await until(() => saved.length === 1, 'the Markdown download');
      assert.equal(saved[0], `${expected.file}-${today()}.md`);
      const md = await made.at(-1)!.text();
      assert.ok(md.startsWith(`# ${title}\n`), md);
      assert.ok(md.includes(`**${lang === 'es' ? 'Etapa' : 'Stage'}:** ${expected.stage}`), md);
      assert.ok(md.includes(lang === 'es' ? 'Sin encargo.' : 'No brief.'), md);
      assert.ok(toastText()?.includes(expected.msg));
    } finally {
      await unmount();
    }
  }
});

test('by keyboard: the menu opens on its first action, arrows reach the export option and it downloads; focus returns to «···»', async () => {
  const id = 'task-keyboard-1';
  rows = [aTask({ id, text: 'Con teclado', over: { brief: 'El encargo' } })];
  slices = []; events = [];
  const { box, unmount } = await mount('es', 'development');
  try {
    const dialog = await openTask(box, 'Con teclado');
    const trg = trigger(dialog);
    trg.focus();
    await act(() => { trg.click(); });
    await until(() => document.activeElement?.getAttribute('role') === 'menuitem', 'the first menu item focused');
    const labels = menuItems(dialog).map(text);
    const target = labels.indexOf('Exportar');
    assert.ok(target > 0, labels.join(' | '));
    for (let i = 0; i < target; i++) {
      await act(() => { document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })); });
    }
    assert.equal(document.activeElement, menuItems(dialog)[target], 'the export option receives the keyboard focus');
    assert.equal((document.activeElement as HTMLElement).tagName, 'BUTTON', 'Enter or Space activates a native button');
    await act(() => { (document.activeElement as HTMLButtonElement).click(); });
    await until(() => saved.length === 1, 'the keyboard download');
    assert.equal(saved[0], `tarea-con-teclado-${today()}.md`);
    assert.equal(document.activeElement, trg, 'the focus returns to the menu’s button after the action');
  } finally {
    await unmount();
  }
});

test('the menu piece gives every touch menu 44 px options, not a screen stylesheet', async () => {
  const css = await readFile(new URL('../web/src/design/tokens.css', import.meta.url), 'utf8');
  const block = [...css.matchAll(/@media \(max-width: 899\.98px\) and \(pointer: coarse\) \{([\s\S]*?)\n\}/g)]
    .map((m) => m[1] ?? '').find((b) => b.includes('.ds-btn:not(.ds-btn--link)')) ?? '';
  assert.match(block, /\.ds-action-trigger \{\s*min-width: var\(--s-control-touch\);\s*\}/);
  assert.match(block, /\.ds-menu-item \{\s*min-height: var\(--s-control-touch\);\s*\}/);
  const screen = await readFile(new URL('../web/src/screens/tasks.css', import.meta.url), 'utf8');
  assert.equal(/\.bt-task-more/.test(screen), false, 'the screen does not resize the menu itself');
});
