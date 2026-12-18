import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, later, nextFrame, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES, type Routes } from './web-dom.ts';
import { until } from './until.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { CommandOption, ProjectView, SessionSummary } from '../src/shared/api.ts';

// One box to write in, for launching a session and for following one (the polish list, «Guía»).

const DEV_MODULES = { profile: 'development' as const, start: 'development' as const, on: MODULES.map((m) => m.id), ask: false };
const COMMANDS: CommandOption[] = [
  { name: 'battuta:kit-quote', title: 'Presupuesto', description: 'Prepara un presupuesto', argumentHint: '', group: 'recipe' },
  { name: 'compact', description: '', descriptionKey: 'commands.builtin.claude.compact', argumentHint: '', group: 'assistant' },
];

let server!: ReturnType<typeof fakeServer>;
function resetServer() {
  const noContent = () => undefined;
  const routes: Routes = {
    ...EMPTY_STATE_ROUTES,
    'GET /api/sessions/s1/commands': COMMANDS,
    'GET /api/sessions/s1/context': { context: { used: 28_000, max: 100_000, percent: 28 } },
    'GET /api/sessions/s1/find': ['README.md', 'docs/plan.md'],
    'POST /api/sessions/s1/messages': noContent,
    'POST /api/sessions/s1/interrupt': noContent,
    'POST /api/drafts/s1': noContent,
    'GET /api/projects/p1/placement': { busyBy: null, existing: [], git: true },
    'GET /api/projects/p1/commands': COMMANDS,
    'GET /api/projects/p1/find': { files: ['README.md', 'docs/plan.md'], branches: [] },
  };
  server = fakeServer(routes);
}
resetServer();

const { appState, t } = await import('../web/src/store.ts');
const { toast } = await import('../web/src/toast.ts');
const { catalog, drafts } = await import('../web/src/catalog.ts');
const { defaults, setProviders } = await import('../web/src/models.ts');
const { sessions, projects, chats } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Composer } = await import('../web/src/components/composer/Composer.tsx');

const project: ProjectView = {
  id: 'p1', path: '/w/demo', name: 'Demo', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 1,
};
const session = (over: Partial<SessionSummary> = {}): SessionSummary => summaryOf({
  id: 's1', name: 'Sesión activa', assistant: 'claude-code', modelRef: 'claude/default', effort: null,
  permissionMode: 'default', state: 'idle', status: 'open', projectPath: '/w/demo', cwd: '/w/demo', ...over,
});

let box: HTMLDivElement;
beforeEach(() => {
  resetServer();
  box = document.createElement('div');
  document.body.append(box);
  catalog.value = { models: [{ value: 'default', displayName: 'Default', description: '', efforts: ['low', 'medium', 'high'], auto: true }], account: null };
  drafts.value = {};
  chats.value = {};
  sessions.value = [];
  projects.value = [project];
  setProviders([]);
  defaults.value = { model: null, effort: null, ultracode: false, permissionMode: 'default', allowBypass: false, favorites: [] };
  appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: DEV_MODULES, capabilities: { openLocal: true } });
});
afterEach(async () => {
  await act(async () => { render(null, box); });
  toast.value = null;
  box.remove();
});

const flush = async (rounds = 4) => {
  for (let i = 0; i < rounds; i++) await act(async () => { await settle(); });
};
const draw = async (props: Record<string, unknown>) => {
  await act(async () => { render(h(Composer as never, props as never), box); });
  await flush();
};
const type = async (value: string) => {
  const ta = box.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => {
    ta.value = value;
    ta.setSelectionRange(value.length, value.length);
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await flush(6);
};
const key = async (k: string) => {
  const ta = box.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { ta.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })); });
  await flush();
};

const MODES: [string, Record<string, unknown>][] = [
  ['launch', { mode: 'launch', project, fixedProject: true }],
  ['session', { mode: 'session', session: session(), splitNarrow: false }],
];

describe('one composer, two modes', () => {
  for (const [name, props] of MODES) {
    it(`${name}: the same card, the same bar and one fixed line of keys`, async () => {
      const tr = t.value;
      await draw(props);
      assert.ok(box.querySelector('.bt-composer-wrap .bt-composer-card'), 'the common card');
      assert.ok(box.querySelector('.bt-composer-card .bt-composer-bar'), 'the bar inside the card');
      for (const label of [tr('session.attach')]) assert.ok(box.querySelector(`button[aria-label="${label}"]`), label);
      assert.equal(box.querySelectorAll('.bt-composer-bar [aria-label] svg').length > 0, true);
      const feet = box.querySelectorAll<HTMLElement>('.bt-composer-foot');
      assert.equal(feet.length, 1, 'one line under the box');
      assert.ok(feet[0]!.classList.contains('bt-composer-keys'), 'the line that keeps one height');
      assert.equal(feet[0]!.getAttribute('data-tip'), text(feet[0]!), 'its whole text in the tooltip');
    });

    it(`${name}: a mention looks the same — an option with no button inside`, async () => {
      await draw(props);
      await type('mira @plan');
      await until(async () => { await flush(1); return box.querySelector('li[role="option"]'); }, 'the mention list');
      const opts = [...box.querySelectorAll('li[role="option"]')];
      assert.ok(opts.length > 0, 'the mention list opens');
      assert.equal(box.querySelector('li[role="option"] button'), null, 'no button inside an option');
      assert.equal(opts[0]!.getAttribute('aria-selected'), 'true');
    });

    it(`${name}: Esc on an open menu only closes it`, async () => {
      await draw(props);
      await type('/');
      await until(async () => { await flush(1); return box.querySelector('.command-menu'); }, 'the / menu');
      assert.doesNotMatch(text(box.querySelector('.command-menu')!), /kit-quote/, 'no recipes in the box');
      let reached = 0;
      const seen = (e: KeyboardEvent) => { if (e.key === 'Escape') reached++; };
      document.addEventListener('keydown', seen);
      try {
        await key('Escape');
      } finally {
        document.removeEventListener('keydown', seen);
      }
      assert.equal(box.querySelector('.command-menu'), null, 'the menu closed');
      assert.equal(reached, 0, 'the Esc stays in the box: it cannot cut the turn too');
    });
  }

  for (const [name, props] of MODES) {
    it(`${name}: the «/» menu stays open when the library changes, with the new list and the same row chosen`, async () => {
      const { commandsTick } = await import('../web/src/library.ts');
      const more: CommandOption[] = [
        ...COMMANDS,
        { name: 'context', description: 'Uso del contexto', argumentHint: '', group: 'assistant' },
        { name: 'config', description: 'Ajustes', argumentHint: '', group: 'assistant' },
      ];
      server.routes['GET /api/sessions/s1/commands'] = [...COMMANDS, more[3]!];
      server.routes['GET /api/projects/p1/commands'] = [...COMMANDS, more[3]!];
      await draw(props);
      await type('/co');
      await until(async () => { await flush(1); return box.querySelectorAll('.command-menu [role="option"]').length === 2; }, 'the / menu with two rows');
      await key('ArrowDown');
      const chosen = () => text(box.querySelector('.command-menu [role="option"][aria-selected="true"]'));
      const before = chosen();
      // A skill saved meanwhile: the lists are asked again.
      server.routes['GET /api/sessions/s1/commands'] = more;
      server.routes['GET /api/projects/p1/commands'] = more;
      await act(async () => { commandsTick.value++; });
      await until(async () => { await flush(1); return box.querySelectorAll('.command-menu [role="option"]').length === 3; }, 'the new list in the open menu');
      assert.equal(chosen(), before, 'the same row still chosen');

      // A list where what is typed matches nothing: then it closes.
      server.routes['GET /api/sessions/s1/commands'] = [COMMANDS[0]!];
      server.routes['GET /api/projects/p1/commands'] = [COMMANDS[0]!];
      await act(async () => { commandsTick.value++; });
      await until(async () => { await flush(1); return !box.querySelector('.command-menu'); }, 'the menu closed: nothing matches');
    });
  }

  it('session: Esc while a new list is on its way keeps the menu closed; a failed read keeps the open one', async () => {
    const { commandsTick } = await import('../web/src/library.ts');
    await draw({ mode: 'session', session: session(), splitNarrow: false });
    await type('/co');
    await until(async () => { await flush(1); return box.querySelector('.command-menu'); }, 'the / menu');
    // A slow read after a library change, and Esc before it arrives.
    const slow = later<CommandOption[]>();
    server.routes['GET /api/sessions/s1/commands'] = () => slow.promise;
    await act(async () => { commandsTick.value++; });
    await until(async () => { await flush(1); return server.to('GET /api/sessions/s1/commands').length >= 2; }, 'the list asked again');
    await key('Escape');
    assert.equal(box.querySelector('.command-menu'), null);
    await act(async () => { slow.resolve(COMMANDS); });
    await flush(6);
    assert.equal(box.querySelector('.command-menu'), null, 'the late list brings no menu back');

    // Open again; a read that fails after the next change keeps what was there.
    server.routes['GET /api/sessions/s1/commands'] = COMMANDS;
    await type('/com');
    await until(async () => { await flush(1); return box.querySelector('.command-menu'); }, 'the / menu again');
    const asked = server.to('GET /api/sessions/s1/commands').length;
    server.routes['GET /api/sessions/s1/commands'] = () => failure(500, 'boom');
    await act(async () => { commandsTick.value++; });
    await until(async () => { await flush(1); return server.to('GET /api/sessions/s1/commands').length > asked; }, 'the list asked again');
    await flush(6);
    assert.ok(box.querySelector('.command-menu'), 'still open with the list it had');
  });

  it('launch: a Library change keeps the «/» menu open', async () => {
    const { libraryTick } = await import('../web/src/library.ts');
    await draw({ mode: 'launch', project, fixedProject: true });
    await type('/co');
    await until(async () => { await flush(1); return box.querySelector('.command-menu'); }, 'the / menu');
    const asked = server.to('GET /api/projects/p1/commands').length;
    await act(async () => { libraryTick.value++; });
    await until(async () => { await flush(1); return server.to('GET /api/projects/p1/commands').length > asked; }, 'the list asked again');
    await flush(6);
    assert.ok(box.querySelector('.command-menu'), 'still open');
  });

  it('launch: the effort sits under the search, before the model list', async () => {
    defaults.value = { ...defaults.value, model: 'claude/default', effort: 'high' };
    await draw({ mode: 'launch', project, fixedProject: true });
    await act(async () => { box.querySelector<HTMLButtonElement>('.bt-model-btn')!.click(); });
    await flush();
    const body = box.querySelector('.bt-model-popover .model-menu-body')!;
    const effort = body.querySelector('.bt-effort-section')!;
    const list = body.querySelector('.model-list')!;
    assert.ok(effort && list, 'the effort and the list are there');
    assert.ok(effort.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING, 'the effort, before the list');
    assert.ok(effort.querySelectorAll('[role="radio"]').length > 0, 'the levels can be chosen');
  });

  it('session: another session closes the «/» menu', async () => {
    await draw({ mode: 'session', session: session(), splitNarrow: false });
    await type('/co');
    await until(async () => { await flush(1); return box.querySelector('.command-menu'); }, 'the / menu');
    server.routes['GET /api/sessions/s2/commands'] = COMMANDS;
    await draw({ mode: 'session', session: session({ id: 's2' }), splitNarrow: false });
    assert.equal(box.querySelector('.command-menu'), null, 'closed with another session');
  });

  it('a file name with «$» goes into the box as it is', async () => {
    server.routes['GET /api/projects/p1/find'] = { files: ['docs/a$$b.md'], branches: [] };
    await draw({ mode: 'launch', project, fixedProject: true });
    await type('mira @a');
    await until(async () => { await flush(1); return box.querySelector('li[role="option"]'); }, 'the mention list');
    await key('Enter');
    assert.equal(box.querySelector('textarea')!.value, 'mira @docs/a$$b.md ');
  });

  it('compact: it starts as one line, the text and «✦ Crear»', async () => {
    await draw({ mode: 'launch', project, fixedProject: true, compact: true });
    assert.ok(box.querySelector('.bt-composer-wrap.is-compact'), 'folded');
    assert.equal(box.querySelector('.bt-composer-left'), null, 'no clip, @, / or selectors');
    assert.equal(box.querySelector('.bt-launch-context'), null, 'no context row');
    assert.equal(box.querySelector('.bt-composer-foot'), null, 'no line of keys');
    assert.equal(box.querySelector('textarea')!.rows, 1, 'one line');
    assert.ok(box.querySelector('.bt-create-btn.ds-btn--ai'), '«✦ Crear» is there, with the AI mark');
  });

  it('compact: it unfolds on focus, and text keeps it open when the focus leaves', async () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    try {
      await draw({ mode: 'launch', project, fixedProject: true, compact: true });
      await act(async () => { box.querySelector<HTMLTextAreaElement>('textarea')!.focus(); });
      await flush();
      assert.equal(box.querySelector('.is-compact'), null, 'unfolded');
      assert.ok(box.querySelector('.bt-composer-bar'), 'with its bar');
      assert.ok(box.querySelector('.bt-launch-context'), 'and its context row');
      await type('Preparar el informe');
      await act(async () => { outside.focus(); });
      await flush();
      assert.equal(box.querySelector('.is-compact'), null, 'with text it stays open');
    } finally {
      outside.remove();
    }
  });

  it('compact: a menu of the box does not fold it; empty and the focus outside folds it', async () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    try {
      await draw({ mode: 'launch', project, fixedProject: true, compact: true });
      await act(async () => { box.querySelector<HTMLTextAreaElement>('textarea')!.focus(); });
      await flush();
      const press = async (el: Element) => {
        await act(async () => {
          el.dispatchEvent(new Event('pointerdown', { bubbles: true }));
          (el as HTMLElement).focus();
          (el as HTMLElement).click();
        });
        await flush();
      };
      await press(box.querySelector('.bt-perm-btn')!);
      const option = [...box.querySelectorAll<HTMLElement>('[role="menuitemradio"]')].find((b) => b.getAttribute('aria-checked') === 'false');
      assert.ok(option, 'the permissions menu opened inside the box');
      const chosen = text(option);
      await press(option);
      assert.equal(box.querySelector('.is-compact'), null, 'choosing in its menu keeps it open');
      assert.ok(text(box.querySelector('.bt-perm-btn')!).length > 0 && chosen.includes(text(box.querySelector('.bt-perm-btn')!).trim()), 'and what was chosen stays');
      // A press outside: nothing moves under the pointer until its click is done (the row pressed stays put).
      await act(async () => {
        outside.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        outside.focus();
      });
      await flush();
      assert.equal(box.querySelector('.is-compact'), null, 'still open while the press is under way');
      await act(async () => { outside.click(); });
      await flush();
      assert.ok(box.querySelector('.bt-composer-wrap.is-compact'), 'empty, and pressed elsewhere: folded again');
    } finally {
      outside.remove();
    }
  });

  it('compact: Tab out of the empty box folds it; a press outside that leaves the caret in it does not', async () => {
    const outside = document.createElement('button');
    document.body.append(outside);
    try {
      await draw({ mode: 'launch', project, fixedProject: true, compact: true });
      const ta = box.querySelector<HTMLTextAreaElement>('textarea')!;
      await act(async () => { ta.focus(); });
      await flush();
      await act(async () => {
        outside.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        outside.click();
      });
      await flush();
      assert.equal(document.activeElement, box.querySelector('textarea'), 'the caret stayed in the box');
      assert.equal(box.querySelector('.is-compact'), null, 'so it stays open');
      await act(async () => { outside.focus(); });
      await flush();
      assert.ok(box.querySelector('.bt-composer-wrap.is-compact'), 'the keyboard leaving it folds it');
    } finally {
      outside.remove();
    }
  });

  it('compact: «✦ Crear» pressed while folded is the same button, says why, and leaves the caret in the box', async () => {
    const tr = t.value;
    await draw({ mode: 'launch', project, fixedProject: true, compact: true });
    const btn = box.querySelector<HTMLButtonElement>('.bt-create-btn')!;
    assert.equal(btn.getAttribute('aria-disabled'), 'true', 'empty: off with its reason');
    await act(async () => { btn.dispatchEvent(new Event('pointerdown', { bubbles: true })); });
    await flush();
    assert.ok(btn.isConnected, 'unfolding does not swap the button under the pointer');
    await act(async () => { btn.click(); });
    await flush();
    assert.equal(text(box.querySelector('.bt-composer-error')), tr('newSession.errorEmpty'), 'the reason stays in sight');
    assert.equal(toast.value?.text, tr('newSession.errorEmpty'), 'pressing it says why');
    assert.equal(document.activeElement, box.querySelector('textarea'), 'the caret goes to the text, not only the notice');
    assert.equal(box.querySelector('.bt-composer-wrap.is-compact'), null, 'the box unfolds with it');
  });

  it('compact: «✦ Crear» pressed with the keyboard unfolds the box and leaves the caret in the text', async () => {
    await draw({ mode: 'launch', project, fixedProject: true, compact: true });
    const btn = box.querySelector<HTMLButtonElement>('.bt-create-btn')!;
    await act(async () => { btn.focus(); });
    assert.ok(box.querySelector('.bt-composer-wrap.is-compact'), 'still folded before the press');
    // Enter and Space on a button dispatch its click: the same path as the mouse and the finger.
    await act(async () => { btn.click(); });
    await flush();
    assert.ok(!box.querySelector('.bt-composer-wrap.is-compact'), 'the box unfolds');
    assert.equal(document.activeElement, box.querySelector('textarea'), 'the caret in the text');
  });

  it('compact: «✦ Crear» off for another reason leaves the focus where that reason asks, never in the text', async () => {
    await draw({ mode: 'launch', project: null, fixedProject: false, compact: true });
    const btn = box.querySelector<HTMLButtonElement>('.bt-create-btn')!;
    assert.equal(btn.getAttribute('aria-disabled'), 'true', 'no project: off with its reason');
    await act(async () => { btn.focus(); btn.click(); });
    await flush();
    await act(async () => { await nextFrame(); });
    assert.equal(document.activeElement, btn, 'folded, the focus stays on the off control with its reason');
    assert.notEqual(document.activeElement, box.querySelector('textarea'), 'never in the text');
    assert.equal(text(box.querySelector('.bt-composer-error')), t.value('launch.mustChoose'), 'the reason is in sight');
  });

  it('a suggestion already used does not come back when the box is drawn again', async () => {
    const props = { mode: 'launch', project, fixedProject: true, preset: { text: 'Resume esto', seq: 1 } };
    await draw(props);
    assert.equal(box.querySelector('textarea')!.value, 'Resume esto');
    const ta = box.querySelector<HTMLTextAreaElement>('textarea')!;
    assert.equal(ta.selectionStart, ta.value.length, 'the caret at its end');
    await act(async () => { render(null, box); });
    await draw(props);
    assert.equal(box.querySelector('textarea')!.value, '', 'the same suggestion is not put back');
  });

  it('session: Esc on a menu while it works does not stop the turn', async () => {
    await draw({ mode: 'session', session: session({ state: 'running' }), splitNarrow: false });
    await type('/');
    await until(async () => { await flush(1); return box.querySelector('.command-menu'); }, 'the / menu');
    await key('Escape');
    assert.equal(server.to('POST /api/sessions/s1/interrupt').length, 0);
  });
});
