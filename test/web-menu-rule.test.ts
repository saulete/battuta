import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { SessionSummary } from '../src/shared/api.ts';

/**
 * The rule of «···» menus (design system): each option is one line, with no words of explanation
 * under or beside it, except Cerrar, Archivar and Borrar: they say under them what they really do. What needs saying (why it is off, what it costs) is its tooltip, or the
 * confirmation. An option that is off still takes the focus and says why. Made-up sessions only.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { sessions } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');
const { MenuItems } = await import('../web/src/components/Menu.tsx');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); };
appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on: MODULES.map((m) => m.id), ask: false } });

/** The session's «···» as the page draws it; `others`, the rest of the open sessions. */
async function sessionMenu(s: SessionSummary, others: SessionSummary[] = []): Promise<HTMLElement[]> {
  sessions.value = [s, ...others];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items: [], seq: 1 };
  await act(async () => { render(null, box); });
  await act(async () => { render(h(SessionPane, { sessionId: s.id, activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} }), box); });
  await flush();
  await act(async () => { box.querySelector<HTMLButtonElement>('.bt-session-more-btn')!.click(); });
  await flush();
  // Its entries in order, whatever part of the menu holds them (what scrolls, a group, the foot).
  return [...box.querySelectorAll<HTMLElement>('.ds-popover[role="menu"] :is([role="menuitem"], .ds-menu-heading, .menu-sep, .menu-info)')];
}

/** An option's words, without the phrase written under Cerrar, Archivar and Borrar. */
const label = (el: Element): string => {
  const copy = el.cloneNode(true) as Element;
  copy.querySelector('.menu-note')?.remove();
  return text(copy);
};

/** What an option says under it. */
const noteOf = (el: Element): string => text(el.querySelector('.menu-note'));

/** One line: an option is its label alone, no second text inside or beside it. */
function oneLine(parts: HTMLElement[]) {
  for (const el of parts) {
    assert.ok(!el.classList.contains('menu-info'), `a loose line of words in the menu: «${text(el)}»`);
    if (el.getAttribute('role') !== 'menuitem') continue;
    assert.equal(el.querySelector('.note'), null, `«${text(el)}» carries a note`);
  }
}

test('a session\'s «···»: every option one line; «Borrar…» off says why, written under it', async () => {
  const parts = await sessionMenu(summaryOf({ id: 's1', status: 'open', state: 'idle' }));
  assert.ok(parts.some((p) => p.getAttribute('role') === 'menuitem'), 'the menu is drawn');
  oneLine(parts);
  const del = parts.find((p) => label(p) === tr('life.delete'))!;
  assert.equal(del.getAttribute('aria-disabled'), 'true', 'off, and still reachable');
  assert.equal(del.hasAttribute('disabled'), false);
  assert.equal(noteOf(del), tr('life.onlyClosedHint'));
  const why = document.getElementById(del.getAttribute('aria-describedby') ?? '');
  assert.equal(why?.textContent, tr('life.onlyClosedHint'), 'read out by a screen reader');
  await act(async () => { render(null, box); });
});

/** The menu's groups: each heading with the options under it, the last group (no heading) as ''. */
function groups(parts: HTMLElement[]): [string, string[]][] {
  const out: [string, string[]][] = [];
  for (const el of parts) {
    if (el.classList.contains('ds-menu-heading')) out.push([text(el), []]);
    else if (el.getAttribute('role') === 'menuitem') {
      if (!out.length || (el.closest('.menu-foot') && !el.previousElementSibling) || (el.previousElementSibling?.classList.contains('menu-sep') && !el.previousElementSibling.nextElementSibling?.classList.contains('ds-menu-heading'))) out.push(['', []]);
      out[out.length - 1]![1].push(label(el));
    }
  }
  return out;
}

test('a session\'s «···» in groups, each under its heading; Cerrar, Archivar and Borrar say what they do', async () => {
  const s = summaryOf({ id: 's3', name: 'informe', status: 'open', state: 'idle' });
  const other = summaryOf({ id: 's4', name: 'otra', status: 'open', state: 'idle' });
  let parts = await sessionMenu(s, [other]);
  oneLine(parts);
  const g = groups(parts);
  assert.deepEqual(g.map(([h]) => h), ['Esta sesión', 'Trabajar con otras', 'Automatizar', 'Llevar a otro sitio', '']);
  assert.deepEqual(g[0]![1], [tr('life.rename'), tr('pins.pin'), tr('life.scheduleMessage')]);
  assert.ok(g[1]![1].includes(tr('life.replyTo')) && g[1]![1].includes(tr('life.coordinate')), g[1]![1].join(' | '));
  assert.ok(g[1]![1].includes(tr('team.switchOn')) && g[1]![1].includes(tr('tasks.convert.menu')));
  assert.equal(g[2]![1][0], tr('session.automatePropose'));
  assert.deepEqual(g[4]![1], [tr('life.closeSession'), tr('life.archive'), tr('life.delete')]);
  const tip = (words: string) => noteOf(parts.find((p) => label(p) === words)!);
  assert.equal(tip(tr('life.closeSession')), 'Se puede retomar. A los 7 días pasa a Archivadas.');
  assert.equal(tip(tr('life.archive')), 'Se cierra y pasa ya a Archivadas; se puede retomar.');
  assert.equal(tip(tr('life.delete')), tr('life.onlyClosedHint'), 'open, «Borrar…» says why it is off');
  // A screen reader hears each group by its heading: the group is named by it, the heading is not read twice.
  const named = [...box.querySelectorAll<HTMLElement>('[role="menu"] [role="group"]')].map((el) => text(document.getElementById(el.getAttribute('aria-labelledby') ?? '')!));
  assert.deepEqual(named, ['Esta sesión', 'Trabajar con otras', 'Automatizar', 'Llevar a otro sitio']);
  assert.ok([...box.querySelectorAll('.ds-menu-heading')].every((el) => el.getAttribute('aria-hidden') === 'true' && el.parentElement?.getAttribute('role') === 'group'));
  // What Cerrar, Archivar and Borrar do is written under them, not again in a tooltip, and heard once,
  // as their description.
  for (const words of [tr('life.closeSession'), tr('life.archive'), tr('life.delete')]) {
    const item = parts.find((p) => label(p) === words)!;
    const note = item.querySelector('.menu-note')!;
    assert.equal(text(note), document.getElementById(item.getAttribute('aria-describedby')!)?.textContent, words);
    assert.equal(item.getAttribute('data-tip'), null, words);
    assert.equal(note.getAttribute('aria-hidden'), 'true', words);
  }
  assert.equal(parts.filter((p) => p.querySelector('.menu-note')).length, 3, 'only those three');
  // Alone, nothing to answer to or to coordinate: those two do not show.
  parts = await sessionMenu(s);
  const alone = groups(parts).find(([h]) => h === 'Trabajar con otras')![1];
  assert.ok(!alone.includes(tr('life.replyTo')) && !alone.includes(tr('life.coordinate')), alone.join(' | '));
  await act(async () => { render(null, box); });
});

test('a closed session\'s «Borrar…» says where it goes; «Llevar a otro sitio» only with what it can do', async () => {
  let parts = await sessionMenu(summaryOf({ id: 's5', status: 'closed', state: 'closed' }));
  assert.equal(noteOf(parts.find((p) => label(p) === tr('life.delete'))!), 'A la papelera de Battuta 7 días; después se pierde.');
  // Closed already, archiving does not say it closes.
  assert.equal(noteOf(parts.find((p) => label(p) === tr('life.archive'))!), 'Pasa ya a Archivadas; se puede retomar.');
  // OpenCode has no Claude app, and with the terminal off there is nowhere else to take it.
  appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on: MODULES.map((m) => m.id).filter((m) => m !== 'terminal'), ask: false } });
  parts = await sessionMenu(summaryOf({ id: 's6', status: 'open', state: 'idle', assistant: 'opencode' }));
  assert.ok(!groups(parts).some(([h]) => h === 'Llevar a otro sitio'), groups(parts).map(([h]) => h).join(' | '));
  appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on: MODULES.map((m) => m.id), ask: false } });
  await act(async () => { render(null, box); });
});

test('an orphan session: «Lo demás, cuando acabe» is the tooltip of its option, not a line of its own', async () => {
  const parts = await sessionMenu(summaryOf({ id: 's2', status: 'open', state: 'orphan' }));
  oneLine(parts);
  const stop = parts.find((p) => label(p) === tr('life.stopAndResumeMenu'))!;
  assert.equal(stop.getAttribute('data-tip'), tr('life.restWhenDone'));
  await act(async () => { render(null, box); });
});

test('the design system says the rule, with a menu that keeps it', async () => {
  const { DesignScreen } = await import('../web/src/design/DesignScreen.tsx');
  await act(async () => { render(h(DesignScreen, {}), box); });
  await flush();
  assert.ok(text(box).includes(tr('design.menuRule')), 'the rule in words');
  const sample = box.querySelector('[data-design-menu-rule]');
  assert.ok(sample?.querySelector('[role="menuitem"][aria-disabled="true"][data-tip]'), 'an option off, with its reason in its tooltip');
  await act(async () => { render(null, box); });
});

test('an option that is off does nothing when pressed', async () => {
  let ran = 0;
  let closed = 0;
  await act(async () => { render(h('div', { role: 'menu' }, h(MenuItems, { items: [{ label: 'Borrar…', off: true, tip: 'Solo cerradas', run: () => { ran++; } }], close: () => { closed++; } })), box); });
  await act(async () => { box.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click(); });
  assert.equal(ran, 0);
  assert.equal(closed, 0, 'the menu stays open');
  // A phone has no tooltips to the touch: pressed, it says why.
  const { toast } = await import('../web/src/toast.ts');
  assert.equal(toast.value?.text, 'Solo cerradas');
  toast.value = null;
  const { ActionMenu } = await import('../web/src/design/primitives.tsx');
  await act(async () => { render(h(ActionMenu, { label: 'Más', items: [{ label: 'Solo lectura', disabled: true, tip: 'Es una copia', onClick: () => { ran++; } }] }), box); });
  await act(async () => { box.querySelector<HTMLButtonElement>('[role="menuitem"]')!.click(); });
  assert.equal(ran, 0);
  assert.equal(toast.peek()?.text, 'Es una copia');
  toast.value = null;
  await act(async () => { render(null, box); });
});

test('what Cerrar, Archivar and Borrar do is in sight with a pointer too, not only on a touch screen', async () => {
  const { readFile } = await import('node:fs/promises');
  const css = await readFile('web/src/shell/shared.css', 'utf8');
  const rule = /\.menu-note \{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.doesNotMatch(rule, /display: none/);
  assert.match(rule, /flex-basis: 100%/, 'a line of its own, under the option');
});
