import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, nextFrame, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { AppState, LibraryView, ProjectView, RecipeView, RoutineView, SessionSummary } from '../src/shared/api.ts';
import type { ModulesView } from '../src/shared/modules.ts';

/**
 * «Vienes de» (4C): a session opened from outside the Bandeja keeps its origin in the address, is
 * drawn by Sesiones and says «‹ origin»; the rail lights the section it came from. `from=inbox` is
 * one more origin: Sesiones with «‹ Te toca». Without `from`, Sesiones with «‹ Sesiones».
 */

const server = fakeServer(EMPTY_STATE_ROUTES);
const { sessionOrigin, inboxOrigin, t } = await import('../web/src/store.ts');
const { openSession } = await import('../web/src/store.ts');
const { sessions, chats, projects, externalLive, sessionsLoaded } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { recipesView } = await import('../web/src/recipes.ts');
const { libraryView } = await import('../web/src/library.ts');
const { cloudView } = await import('../web/src/usage.ts');
const { deliverableNames } = await import('../web/src/deliverables.ts');
const { parseOrigin, originParam } = await import('../web/src/origin.ts');
const { userActed } = await import('../web/src/user-acted.ts');
const { originBack, originSection, sessionHome } = await import('../web/src/session-origin.ts');
const { legacyHash, ROUTES } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { InboxWorkspace } = await import('../web/src/inbox/index.ts');
const { SessionsWorkspace } = await import('../web/src/screens/SessionsWorkspace.tsx');
const { NavRail } = await import('../web/src/shell/NavRail.tsx');
const { MobileBar } = await import('../web/src/shell/MobileBar.tsx');
const { appState, go } = await import('../web/src/store.ts');

// Routines come back as the tests set them: the page reloads them on its own and would empty them.
server.routes['GET /api/routines'] = () => routinesView.value;

const ALL_MODULES = [
  'sessions', 'yourTurn', 'projects', 'files', 'search', 'outside', 'remoteControl', 'models', 'usage',
  'notifications', 'trash', 'settings', 'routines', 'deliverables', 'library', 'recipes', 'history',
  'documents', 'calendar', 'terminal', 'vcs', 'worktrees',
];
const modulesWith = (on: readonly string[]): ModulesView => ({ profile: 'development', start: 'development', on: [...on], ask: false });
const appWith = (on: readonly string[] = ALL_MODULES): AppState => stateOf({ lang: 'es', modules: modulesWith(on) });

const routine = (over: Partial<RoutineView> & { id: string; name: string }): RoutineView => ({
  projectPath: '/w/demo', kind: 'ai', schedule: '0 9 * * *', missed: 'skip', notify: 'problems',
  paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [], permissionMode: 'default', ...over,
});
const project = (over: Partial<ProjectView> & { id: string; name: string; path: string }): ProjectView => ({
  exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: Date.now(), space: true, ...over,
});
const recipe = (name: string, title: string): RecipeView => ({
  layer: 'user-local', layerKind: 'library', name, title, description: '', invocation: `/battuta:${name}`, writable: true,
  enabled: true, hint: false, modelMayUse: false, fields: [], needsFiles: false, problems: [], canLaunch: true,
});
const library = (section: string, piece: LibraryView['layers'][number]['pieces'][number]): LibraryView => ({
  layers: [{ id: section, kind: 'library', writable: true, folder: `/home/.battuta/${section}`, pieces: [piece] }],
  proposals: [],
  bridge: { state: 'ok', claude: { version: null, min: '2', tooOld: false, usingBundled: true } },
});
const ask = (id: string, name: string, at = Date.now() - 1000) => summaryOf({
  id, name, state: 'requires_action', updatedAt: at,
  asks: [{ id: `ask-${id}`, ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, rule: null, acceptEdits: false, createdAt: at }],
});

const box = document.createElement('div');
document.body.append(box);
beforeEach(async () => {
  await act(async () => { render(null, box); });
  sessions.value = [];
  chats.value = {};
  sessionsLoaded.value = false;
  projects.value = [];
  externalLive.value = [];
  deliverableNames.value = {};
  cloudView.value = { routines: [], at: null, busy: false, incomplete: false };
});
async function draw(node: Parameters<typeof render>[0]) {
  await act(async () => { render(node, box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
async function clear() { await act(async () => { render(null, box); }); }
/** Goes to `hash` as a link would, and lets the page follow it. */
async function at(hash: string) {
  location.hash = hash;
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await settle();
}
/** A session with this address, its chat answered by the fake server. */
async function openFrom(hash: string, s: SessionSummary) {
  sessions.value = [s];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items: [], seq: 1 };
  await at(hash);
  await draw(h(SessionsWorkspace, {}));
}
/** The same, drawn by the screen the page picks for the address (Sesiones or the Bandeja's piece). */
async function openRouted(hash: string, s: SessionSummary) {
  sessions.value = [s];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items: [], seq: 1 };
  await at(hash);
  await draw(h(SessionsWorkspace, {}));
}

describe('the origin of a session', () => {
  it('reads and writes each origin, and ignores anything malformed', () => {
    assert.deepEqual(parseOrigin('routines:r-a'), { kind: 'routines', key: 'r-a' });
    assert.deepEqual(parseOrigin('recipes:mi receta'), { kind: 'recipes', name: 'mi receta' });
    assert.deepEqual(parseOrigin('library:mi-skill'), { kind: 'library', name: 'mi-skill' });
    assert.deepEqual(parseOrigin('deliverables:d-1'), { kind: 'deliverables', id: 'd-1' });
    assert.deepEqual(parseOrigin('project:p-1'), { kind: 'project', id: 'p-1' });
    assert.equal(originParam({ kind: 'routines', key: 'r-a' }), 'routines:r-a');
    assert.equal(originParam({ kind: 'deliverables', id: 'd-1' }), 'deliverables:d-1');
    assert.deepEqual(parseOrigin('library'), { kind: 'library', name: '' }, 'the section, with no piece');
    assert.equal(originParam({ kind: 'library', name: '' }), 'library');
    assert.equal(originBack({ kind: 'library', name: '' })?.href, '#/library', '«‹ Skills» opens Skills');
    // The piece does not exist yet («✦ Nueva …»): each section names itself, with no key.
    assert.deepEqual(parseOrigin('routines'), { kind: 'routines', key: '' });
    assert.deepEqual(parseOrigin('recipes'), { kind: 'recipes', name: '' });
    assert.equal(originParam({ kind: 'routines', key: '' }), 'routines');
    assert.equal(originParam({ kind: 'recipes', name: '' }), 'recipes');
    assert.equal(originBack({ kind: 'routines', key: '' })?.href, '#/routines');
    assert.equal(originBack({ kind: 'recipes', name: '' })?.href, '#/recipes');
    for (const raw of [null, '', 'x', 'routines:', 'recipes:', 'project:', 'other:r-a', `routines:${'a'.repeat(5000)}`]) {
      assert.equal(parseOrigin(raw), null, `«${String(raw).slice(0, 30)}» is no origin`);
    }
  });

  it('«from=sessions» is «Todas las sesiones»: read and written, with its page as its way back, and Sesiones lit', () => {
    appState.value = appWith();
    assert.deepEqual(parseOrigin('sessions'), { kind: 'sessions' });
    assert.equal(parseOrigin('sessions:x'), null, 'it has no piece');
    assert.equal(originParam({ kind: 'sessions' }), 'sessions');
    assert.equal(originSection({ kind: 'sessions' }), null);
    assert.equal(sessionHome({ kind: 'sessions' }), 'sessions');
    assert.equal(originBack({ kind: 'sessions' })?.label, 'Todas las sesiones');
    assert.equal(originBack({ kind: 'sessions' })?.href, '#/sessions/all');
  });

  it('«from=inbox» is read and written, with Te toca as its way back, and keeps its project', async () => {
    appState.value = appWith();
    assert.deepEqual(parseOrigin('inbox'), { kind: 'inbox' }, 'an old link, with no project');
    assert.deepEqual(parseOrigin('inbox:p1'), { kind: 'inbox', projectId: 'p1' });
    assert.equal(originParam({ kind: 'inbox' }), 'inbox');
    assert.equal(originParam({ kind: 'inbox', projectId: 'p1' }), 'inbox:p1');
    assert.equal(originSection({ kind: 'inbox', projectId: 'p1' }), null, 'not a section of the rail');
    assert.equal(originBack({ kind: 'inbox' })?.href, '#/your-turn', '«‹ Te toca»');
    assert.equal(originBack({ kind: 'inbox', projectId: 'p1' })?.href, '#/your-turn?project=p1', 'with the filter it came from');
    assert.equal(originBack({ kind: 'inbox' })?.label, 'Te toca');
    assert.equal(parseOrigin('inbox:'), null, 'a project value is needed');
    assert.equal(parseOrigin(`inbox:${'a'.repeat(5000)}`), null);
    await at('#/your-turn?project=p1');
    assert.deepEqual(inboxOrigin(), { kind: 'inbox', projectId: 'p1' }, 'the Bandeja keeps its filter');
    await at('#/routines?project=p1');
    assert.deepEqual(inboxOrigin(), { kind: 'inbox' }, 'another screen never lends its project to the Bandeja');
  });

  it('where a session belongs: the section it came from, or Sesiones', () => {
    appState.value = appWith();
    projects.value = [project({ id: 'p1', name: 'Proyecto Demo', path: '/w/demo' })];
    assert.equal(sessionHome(null), 'sessions', 'no origin: Sesiones');
    assert.equal(sessionHome({ kind: 'inbox' }), 'sessions', 'from Te toca: Sesiones, with «‹ Te toca»');
    assert.equal(sessionHome({ kind: 'routines', key: 'r-a' }), 'origin');
    assert.equal(sessionHome({ kind: 'project', id: 'p1' }), 'origin');
    assert.equal(sessionHome({ kind: 'project', id: 'gone' }), 'sessions', 'a project nobody sees: Sesiones');
    appState.value = appWith(ALL_MODULES.filter((m) => m !== 'routines'));
    assert.equal(sessionHome({ kind: 'routines', key: 'r-a' }), 'sessions', 'its module off: Sesiones');
  });

  it('an old link to En marcha is rewritten to Sesiones', () => {
    assert.equal(legacyHash('#/running'), '#/sessions');
    assert.equal(legacyHash('#running'), '#/sessions');
    assert.equal(legacyHash('#/running?x=1'), '#/sessions?x=1', 'what follows «?» goes along');
    assert.equal(legacyHash('#/sessions'), null);
    assert.equal(legacyHash('#/session/s1'), null);
    assert.equal(legacyHash('#/project/p1/sessions?session=s1'), '#/session/s1?from=project%3Ap1');
    assert.equal(legacyHash('#project/p1/sessions?session=s%201'), '#/session/s%201?from=project%3Ap1');
    assert.equal(legacyHash('#/project/p1/sessions?outside=e1'), '#/outside/e1?from=project%3Ap1');
    assert.equal(legacyHash('#/project/p1/sessions'), null, 'the tab, with no session named');
    assert.equal(legacyHash(''), null);
    assert.ok(ROUTES.includes('sessions'));
    assert.ok(!(ROUTES as readonly string[]).includes('running'), 'En marcha is no screen of its own any more');
  });

  it('the Bandeja keeps «from=inbox» while the tab of the same session changes', async () => {
    appState.value = appWith();
    await at('#/session/s1?from=inbox');
    await act(async () => { go('session', 's1', 'files'); });
    await settle();
    assert.equal(location.hash, '#/session/s1/files?from=inbox');
    await act(async () => { go('session', 's2'); });
    await settle();
    assert.equal(location.hash, '#/session/s2', 'another session asked for from the chat: Sesiones');
  });

  it('openSession leaves the origin in the address', async () => {
    appState.value = appWith();
    await act(async () => { openSession('s1', { from: { kind: 'routines', key: 'r-a' } }); });
    await settle();
    assert.equal(location.hash, '#/session/s1?from=routines%3Ar-a');
    assert.deepEqual(sessionOrigin.value, { kind: 'routines', key: 'r-a' });
    await act(async () => { openSession('s1', { tab: 'files', from: { kind: 'routines', key: 'r-a' } }); });
    await settle();
    assert.equal(location.hash, '#/session/s1/files?from=routines%3Ar-a');
    await act(async () => { openSession('s2'); });
    await settle();
    assert.equal(location.hash, '#/session/s2', 'another session, no origin');
    assert.equal(sessionOrigin.value, null);
  });

  it('openSession reopens the same session without from and keeps its origin and room', async () => {
    appState.value = appWith();
    await at('#/session/s1?from=routines%3Ar-a&room=p1');
    await act(async () => { openSession('s1', { tab: 'files' }); });
    await settle();
    assert.equal(location.hash, '#/session/s1/files?from=routines%3Ar-a&room=p1', 'the tab changes, the origin and the room stay');
    await act(async () => { openSession('s1'); });
    await settle();
    assert.equal(location.hash, '#/session/s1?from=routines%3Ar-a&room=p1', 'back to the chat, still the same place');
  });

  it('rewriting the tab keeps the origin; opening another session does not', async () => {
    appState.value = appWith();
    await at('#/session/s1?from=recipes%3Ami-receta');
    await act(async () => { go('session', 's1', 'files'); });
    await settle();
    assert.equal(location.hash, '#/session/s1/files?from=recipes%3Ami-receta');
    await act(async () => { go('session', 's2'); });
    await settle();
    assert.equal(location.hash, '#/session/s2', 'a lateral move goes to the Bandeja, as today');
    await at('#/session/s1?from=basura');
    await act(async () => { go('session', 's1', 'files'); });
    await settle();
    assert.equal(location.hash, '#/session/s1/files', 'a value that is not an origin is not carried along');
  });

  it('with an origin, no column, «‹ the routine» and the rail on Automatizar', async () => {
    appState.value = appWith();
    projects.value = [project({ id: 'p1', name: 'Proyecto Demo', path: '/w/demo' })];
    routinesView.value = { routines: [routine({ id: 'a', name: 'Informe diario' })], scheduled: [], proposals: [], attention: [] };
    const s = summaryOf({ id: 's1', name: 'Sesión de la rutina', projectPath: '/w/demo' });
    await openFrom('#/session/s1?from=routines%3Ar-a', s);
    assert.equal(routinesView.value.routines.find((r) => r.id === 'a')?.name, 'Informe diario', 'the routine is still loaded');
    assert.equal(originBack({ kind: 'routines', key: 'r-a' })?.href, '#/routines/r-a', 'and the way back finds it');

    assert.equal(box.querySelector('.bt-inbox-pane'), null, 'no Bandeja list beside it');
    assert.equal(box.querySelector('.bt-sessions-col'), null, 'no Sesiones column either: 4C');
    assert.ok(box.querySelector('.bt-col-chat'), 'the chat takes the room');
    const back = box.querySelector<HTMLAnchorElement>('a.bt-session-back');
    assert.ok(back, '«‹ the origin» is a link');
    assert.equal(back.getAttribute('href'), '#/routines/r-a');
    assert.equal(back.getAttribute('aria-label'), 'Volver a Informe diario');
    assert.match(text(back), /‹\s*Informe diario/);
    assert.ok(
      document.activeElement?.className.includes('name-btn'),
      'the keyboard starts at the session\'s title',
    );

    await clear();
    await draw(h(NavRail, { collapsed: false, onToggle() {} }));
    const automate = [...box.querySelectorAll<HTMLButtonElement>('.bt-rail-item')].find((b) => text(b) === t.value('rail.automate'));
    assert.ok(automate, 'Automatizar is in the rail');
    assert.equal(automate!.getAttribute('aria-current'), 'page');
    const inbox = [...box.querySelectorAll<HTMLButtonElement>('.bt-rail-item')].find((b) => text(b) === t.value('shell.inbox'));
    assert.equal(inbox!.getAttribute('aria-current'), null, 'not the Bandeja');
  });

  it('J moves through the Bandeja sheets; a session with an origin is in Sesiones', async () => {
    appState.value = appWith();
    routinesView.value = { routines: [routine({ id: 'a', name: 'Informe diario' })], scheduled: [], proposals: [], attention: [] };
    const s1 = ask('s1', 'La primera');
    const s2 = ask('s2', 'La segunda');
    sessions.value = [s1, s2];
    server.routes['GET /api/sessions/s1'] = { summary: s1, items: [], seq: 1 };
    server.routes['GET /api/sessions/s2'] = { summary: s2, items: [], seq: 1 };
    // The Bandeja: the row opens its sheet, and J goes to the next row's, never to a chat.
    await at('#/your-turn');
    await draw(h(InboxWorkspace, {}));
    const row = [...box.querySelectorAll<HTMLButtonElement>('.bt-col-inbox .ds-row')].find((b) => text(b).includes('La primera'));
    assert.ok(row, 'the first row is in Te toca');
    await act(async () => { row.click(); });
    await settle();
    assert.equal(location.hash, '#/your-turn', 'the row stays in the Bandeja');
    assert.match(text(box.querySelector('.bt-session-turn')), /La primera/);
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true })); });
    await settle();
    assert.match(text(box.querySelector('.bt-session-turn')), /La segunda/, 'J goes to the next sheet');
    assert.equal(location.hash, '#/your-turn');
    // The same session, from a routine, keeps 4C: no column, and its way back.
    await at('#/session/s1?from=routines%3Ar-a');
    await settle();
    await draw(h(SessionsWorkspace, {}));
    assert.equal(box.querySelector('.bt-sessions-col'), null, 'no column with an origin outside the Bandeja');
    assert.match(text(box.querySelector('a.bt-session-back')), /‹\s*Informe diario/);
    assert.equal(location.hash, '#/session/s1?from=routines%3Ar-a');
  });

  it('«Siguiente» still opens the next session of Te toca, with the Bandeja as its origin', async () => {
    appState.value = appWith();
    userActed.value = true;
    const s1 = ask('s1', 'La del origen');
    const s2 = summaryOf({
      id: 's2',
      name: 'La siguiente',
      projectPath: '/w/demo',
      state: 'idle',
      unseen: true,
      lastTurnOk: true,
      lastTurnAt: Date.now() - 1000,
      updatedAt: Date.now() - 1000,
    });
    sessions.value = [s1, s2];
    server.routes['GET /api/sessions/s1'] = {
      summary: s1,
      items: [{ kind: 'ask', id: 'ask-s1', ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, rule: null, acceptEdits: false, status: 'waiting' }],
      seq: 1,
    };
    server.routes['GET /api/sessions/s2'] = { summary: s2, items: [], seq: 1 };
    server.routes['POST /api/sessions/s1/asks/ask-s1'] = {};
    server.routes['POST /api/sessions/s2/seen'] = { before: null, unanswered: null };
    await at('#/session/s1?from=routines%3Ar-a');
    await draw(h(SessionsWorkspace, {}));
    const allow = [...box.querySelectorAll<HTMLButtonElement>('.bt-session-pane .wait-card button')].find((b) =>
      text(b).includes(t.value('ask.allowOnce')),
    );
    assert.ok(allow, 'the ask is answered from the session');
    await act(async () => { allow.click(); });
    await settle();
    // The answer left this session; «Siguiente» now offers the other one waiting.
    sessions.value = [summaryOf({ ...s1, state: 'idle', asks: [] }), s2];
    await act(async () => { await settle(); });
    assert.ok(box.querySelector('.next-bar'), '«Siguiente» offers the waiting one');
    const next = [...box.querySelectorAll<HTMLButtonElement>('.next-bar button')].find((b) => text(b).startsWith(t.value('session.go')))!;
    await act(async () => { next.click(); });
    await settle();
    assert.equal(location.hash, '#/session/s2?from=inbox', '«Siguiente» is something of Te toca: the Bandeja as origin');
    assert.match(text(box.querySelector('.bt-session-pane')), /La siguiente/);
    // Leaving it without a word sets it aside, because «Siguiente» opened it from Te toca.
    await clear();
    await settle();
    assert.deepEqual(server.to('POST /api/sessions/s2/seen').map((c) => c.body), [{ left: true }]);
  });

  it('a session that is not there still says «‹ volver» and keeps the phone\'s arrow', async () => {
    appState.value = appWith();
    routinesView.value = { routines: [routine({ id: 'a', name: 'Informe diario' })], scheduled: [], proposals: [], attention: [] };
    sessions.value = [];
    sessionsLoaded.value = true;
    await at('#/session/gone?from=routines%3Ar-a');
    await draw(h(SessionsWorkspace, {}));
    assert.match(text(box.querySelector('.bt-empty-pane')), /no existe/);
    const back = box.querySelector<HTMLAnchorElement>('a.bt-session-back');
    assert.equal(back?.getAttribute('href'), '#/routines/r-a');
    const arrow = box.querySelector<HTMLButtonElement>('.bt-session-pane .bt-mobile-back-btn');
    assert.equal(arrow?.getAttribute('aria-label'), 'Volver a Informe diario');
  });

  it('falls back to the section when the routine is gone, and to Sesiones when its module is off', async () => {
    appState.value = appWith();
    projects.value = [project({ id: 'p1', name: 'Proyecto Demo', path: '/w/demo' })];
    routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
    await openFrom('#/session/s1?from=routines%3Ar-gone', summaryOf({ id: 's1', name: 'Huérfana', projectPath: '/w/demo' }));
    const back = box.querySelector<HTMLAnchorElement>('a.bt-session-back');
    assert.equal(back?.getAttribute('href'), '#/routines', 'the section, with nothing chosen');
    assert.match(text(back), /‹\s*Rutinas/);
    await clear();

    appState.value = appWith(ALL_MODULES.filter((m) => !['routines', 'recipes', 'library'].includes(m)));
    await openRouted('#/session/s1?from=routines%3Ar-gone', summaryOf({ id: 's1', name: 'Huérfana', projectPath: '/w/demo' }));
    assert.ok(box.querySelector('.bt-sessions-col'), 'Rutinas off: Sesiones, with its column');
    assert.match(box.querySelector('a.bt-session-back')?.getAttribute('href') ?? '', /^#\/sessions$/, 'and «‹ Sesiones», never a section nobody sees');
  });

  it('a deliverable says its name when the page has seen it, «‹ Entregables» otherwise', async () => {
    appState.value = appWith();
    deliverableNames.value = {};
    await openFrom('#/session/s1?from=deliverables%3Ad-1', summaryOf({ id: 's1', name: 'La del informe', projectPath: '/w/demo' }));
    let back = box.querySelector<HTMLAnchorElement>('a.bt-session-back');
    assert.equal(back?.getAttribute('href'), '#/deliverables?doc=d-1', 'the document, even without its name');
    assert.match(text(back), /‹\s*Entregables/);
    await clear();

    deliverableNames.value = { 'd-1': 'informe-final.md' };
    await openFrom('#/session/s1?from=deliverables%3Ad-1', summaryOf({ id: 's1', name: 'La del informe', projectPath: '/w/demo' }));
    back = box.querySelector<HTMLAnchorElement>('a.bt-session-back');
    assert.equal(back?.getAttribute('href'), '#/deliverables?doc=d-1');
    assert.match(text(back), /‹\s*informe-final\.md/);
    deliverableNames.value = {};
  });

  it('a project origin comes back to the project, also from its document tab', async () => {
    appState.value = appWith();
    projects.value = [project({ id: 'p1', name: 'Proyecto Demo', path: '/w/demo' })];
    const back = originBack({ kind: 'project', id: 'p1' });
    assert.equal(back?.href, '#/project/p1');
    assert.equal(back?.label, 'Proyecto Demo', 'the project’s name');
    await openFrom('#/session/s1/document?doc=d-1&from=project%3Ap1', summaryOf({ id: 's1', name: 'La del informe', projectPath: '/w/demo' }));
    assert.equal(box.querySelector<HTMLAnchorElement>('a.bt-session-back')?.getAttribute('href'), '#/project/p1');
    assert.equal(box.querySelector('.bt-sessions-col'), null, 'a project origin keeps 4C: no column');
  });

  it('a scheduled message and a session’s own cron keep their row', () => {
    appState.value = appWith();
    routinesView.value = {
      routines: [],
      scheduled: [{ id: 'sc1', sessionId: 's1', text: 'Mándame el resumen del día', at: Date.now() + 3_600_000, createdAt: 1, attempts: 0 }],
      proposals: [],
      attention: [],
    };
    sessions.value = [summaryOf({
      id: 's1', name: 'Con cron', projectPath: '/w/demo',
      crons: [{ id: 'c1', schedule: '0 9 * * *', recurring: true, prompt: 'Vigila el despliegue: cada mañana', next: null }],
    })];
    const scheduled = originBack({ kind: 'routines', key: 's-sc1' });
    assert.equal(scheduled?.href, '#/routines/s-sc1', 'the scheduled row itself');
    assert.match(scheduled!.label, /resumen del día/);
    const cron = originBack({ kind: 'routines', key: 'c-s1-c1' });
    assert.equal(cron?.href, '#/routines/c-s1-c1', 'the session cron row itself');
    assert.match(cron!.label, /Vigila el despliegue/);
  });

  it('a recipe or skill not read yet opens by its name while the view arrives', async () => {
    appState.value = appWith();
    recipesView.value = null;
    libraryView.value = null;
    const bridge = library('user-local', {
      kind: 'skill', name: 'mi-skill', description: '', enabled: true, recipe: false, modelMayUse: false,
      problems: [], invocation: '/mi-skill', sameNameIn: [],
    }).bridge;
    server.routes['GET /api/recipes'] = { recipes: [recipe('mi-receta', 'Mi receta')], proposals: [], bridge };
    server.routes['GET /api/library'] = library('user-local', {
      kind: 'skill', name: 'mi-skill', description: '', enabled: true, recipe: false, modelMayUse: false,
      problems: [], invocation: '/mi-skill', sameNameIn: [],
    });

    const back = originBack({ kind: 'recipes', name: 'mi-receta' });
    assert.equal(back?.href, '#/recipes/mi-receta', 'the name it came from is the address');
    assert.equal(back?.label, 'mi-receta', 'and its name while the view is not here');
    const skill = originBack({ kind: 'library', name: 'mi-skill' });
    assert.equal(skill?.href, '#/library/mi-skill');
    assert.equal(skill?.label, 'mi-skill');

    await settle();
    assert.ok(server.to('GET /api/recipes').length >= 1, 'the recipe view was asked for');
    assert.ok(server.to('GET /api/library').length >= 1, 'the skill view was asked for');
    assert.equal(originBack({ kind: 'recipes', name: 'mi-receta' })?.label, 'Mi receta', 'the title, once read');
    assert.equal(originBack({ kind: 'library', name: 'mi-skill' })?.label, 'mi-skill', 'the skill, once read');
    assert.equal(originBack({ kind: 'recipes', name: 'no-existe' })?.href, '#/recipes', 'read and gone: its section');
  });

  it('a cloud routine key keeps its name', () => {
    appState.value = appWith();
    cloudView.value = {
      routines: [{ id: 'c1', name: 'Informe de la nube', schedule: null, runOnceAt: null, enabled: true, next: null, ended: null }],
      at: null, busy: false, incomplete: false,
    };
    const back = originBack({ kind: 'routines', key: 'n-c1' });
    assert.equal(back?.label, 'Informe de la nube');
    assert.equal(back?.href, '#/routines/n-c1');
    cloudView.value = { routines: [], at: null, busy: false, incomplete: false };
  });

  it('«‹» puts the focus on the title of the screen it returns to', async () => {
    appState.value = appWith();
    routinesView.value = { routines: [routine({ id: 'a', name: 'Informe diario' })], scheduled: [], proposals: [], attention: [] };
    const dest = document.createElement('main');
    const screen = document.createElement('div');
    screen.className = 'screen';
    const title = document.createElement('h1');
    title.textContent = 'Rutinas';
    screen.append(title);
    dest.append(screen);
    document.body.append(dest);
    await openFrom('#/session/s1?from=routines%3Ar-a', summaryOf({ id: 's1', name: 'La de la rutina', projectPath: '/w/demo' }));
    await act(async () => { originBack({ kind: 'routines', key: 'r-a' })!.go(); });
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    await act(async () => { await nextFrame(); await nextFrame(); });
    assert.equal(
      document.activeElement,
      title,
      `not «body» (tabindex=${title.getAttribute('tabindex')}, active=${document.activeElement?.outerHTML.slice(0, 80)})`,
    );
    dest.remove();
    await clear();
  });

  it('the phone bar lights where the session belongs: Sesiones, the Bandeja, Entregables, and «Más» for Automatizar or a project', async () => {
    appState.value = appWith();
    projects.value = [project({ id: 'p1', name: 'Proyecto Demo', path: '/w/demo' })];
    const bar = async (hash: string) => {
      await at(hash);
      await draw(h(MobileBar, { onOpenGuide() {} }));
      return {
        item: (label: string) => [...box.querySelectorAll<HTMLButtonElement>('.bt-mobile-item')].find((b) => text(b) === label),
        current: () => [...box.querySelectorAll('.bt-mobile-item[aria-current="page"]')],
      };
    };
    let view = await bar('#/session/s1?from=project%3Ap1');
    assert.equal(view.item('Más')?.getAttribute('aria-current'), 'page', 'Proyectos lives in «Más»: it lights');
    assert.equal(view.current().length, 1, 'only it');
    await clear();

    view = await bar('#/session/s1');
    assert.equal(view.item('Sesiones')?.getAttribute('aria-current'), 'page', 'no origin: Sesiones');
    await clear();

    view = await bar('#/sessions');
    assert.equal(view.item('Sesiones')?.getAttribute('aria-current'), 'page');
    await clear();

    view = await bar('#/session/s1?from=inbox');
    assert.equal(view.item('Sesiones')?.getAttribute('aria-current'), 'page', 'from Te toca, the session is in Sesiones');
    assert.equal(view.item('Te toca')?.getAttribute('aria-current'), null);
    await clear();

    view = await bar('#/session/s1?from=deliverables%3Ad-1');
    assert.equal(view.item('Entregables')?.getAttribute('aria-current'), 'page');
    assert.equal(view.item('Te toca')?.getAttribute('aria-current'), null);
    await clear();

    view = await bar('#/session/s1?from=routines%3Ar-a');
    assert.equal(view.item('Más')?.getAttribute('aria-current'), 'page', 'Automatizar lives in «Más»: it lights');
    assert.equal(view.current().length, 1, 'only it');
    await clear();
  });

  it('an outside session with an origin draws in Sesiones, with «‹»', async () => {
    appState.value = appWith();
    deliverableNames.value = {};
    projects.value = [project({ id: 'p1', name: 'Proyecto Demo', path: '/w/demo' })];
    externalLive.value = [{ id: 'ext-1', name: 'Sesión en VS Code', cwd: '/w/demo', pid: 123, status: 'idle', pending: null, entrypoint: 'claude-vscode' }];
    server.routes['GET /api/external/ext-1'] = {
      view: {
        id: 'ext-1', name: 'Sesión en VS Code', cwd: '/w/demo', projectPath: '/w/demo', entrypoint: 'claude-vscode',
        provider: 'claude', alive: true, status: 'idle', archived: false, handedOut: null, forbidden: false,
      },
      items: [], pending: null, waitingToAdopt: false,
    };
    await at('#/outside/ext-1?from=deliverables%3Ad-1');
    await draw(h(SessionsWorkspace, {}));
    assert.equal(box.querySelector('.bt-inbox-pane'), null, 'no Bandeja list');
    assert.equal(box.querySelector('.bt-sessions-col'), null, 'no Sesiones column: 4C');
    assert.match(text(box.querySelector('a.bt-session-back')), /‹\s*Entregables/);
    assert.match(text(box.querySelector('.bt-session-pane')), /Sesión en VS Code/);
  });

  it('a project origin lights its row in the rail, and a hidden project falls to Sesiones', async () => {
    appState.value = appWith();
    const p1 = project({ id: 'p1', name: 'Proyecto Demo', path: '/w/demo' });
    projects.value = [p1];
    await openFrom('#/session/s1?from=project%3Ap1', summaryOf({ id: 's1', name: 'Del proyecto', projectPath: '/w/demo' }));
    let back = box.querySelector<HTMLAnchorElement>('a.bt-session-back');
    assert.equal(back?.getAttribute('href'), '#/project/p1');
    assert.match(text(back), /‹\s*Proyecto Demo/);
    assert.equal(box.querySelector('.bt-session-project'), null, 'the project crumb would say the same');
    await clear();
    await draw(h(NavRail, { collapsed: false, onToggle() {} }));
    const row = [...box.querySelectorAll<HTMLButtonElement>('.bt-rail-item')].find((b) => text(b).includes('Proyecto Demo'));
    assert.equal(row?.getAttribute('aria-current'), 'page', 'the project, not the Bandeja');
    await clear();

    // Another project's session: the origin is one project and the session belongs to another, so the
    // crumb stays (it goes to the session's project, not the origin).
    const p2 = project({ id: 'p2', name: 'Otro proyecto', path: '/w/other' });
    projects.value = [p1, p2];
    await openFrom('#/session/s2?from=project%3Ap1', summaryOf({ id: 's2', name: 'Del otro', projectPath: '/w/other' }));
    assert.match(text(box.querySelector('.bt-session-project')), /Otro proyecto/, 'its own project, not the origin');
    await clear();

    // Hidden, not deleted: no way back to a project nobody sees, so Sesiones.
    projects.value = [project({ ...p1, hidden: true })];
    await openRouted('#/session/s1?from=project%3Ap1', summaryOf({ id: 's1', name: 'Del proyecto', projectPath: '/w/demo' }));
    assert.ok(box.querySelector('.bt-sessions-col'), 'hidden project: Sesiones, with its column');
    await clear();

    // Without origin: Sesiones; with «from=inbox»: Sesiones too, with «‹ Te toca».
    projects.value = [p1];
    await openRouted('#/session/s1', summaryOf({ id: 's1', name: 'Sin origen', projectPath: '/w/demo' }));
    assert.ok(box.querySelector('.bt-sessions-col'), 'Sesiones\' column');
    assert.equal(box.querySelector('.bt-inbox-pane'), null, 'not the Bandeja');
    await clear();
    await openRouted('#/session/s1?from=inbox', summaryOf({ id: 's1', name: 'De la Bandeja', projectPath: '/w/demo' }));
    assert.ok(box.querySelector('.bt-sessions-col'), 'Sesiones with its column');
    assert.match(text(box.querySelector('a.bt-session-back')), /‹\s*Te toca/, 'and «‹ Te toca»');
    await clear();
  });

  it('J moves through the Bandeja sheets, never to a chat', async () => {
    appState.value = appWith();
    const list = [ask('t1', 'Uno'), ask('t2', 'Dos'), ask('t3', 'Tres')];
    sessions.value = list;
    for (const s of list) server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items: [], seq: 1 };
    await at('#/your-turn');
    await draw(h(InboxWorkspace, {}));
    const press = async () => {
      await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true })); });
      for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
    };
    await press();
    assert.match(text(box.querySelector('.bt-session-turn')), /Uno/);
    assert.equal(location.hash, '#/your-turn', 'no chat, no origin');
    await press();
    assert.match(text(box.querySelector('.bt-session-turn')), /Dos/, 'the second J moves on');
    assert.equal(location.hash, '#/your-turn');
  });

  it('from a session of the Bandeja, the link to its coordinator opens it in Sesiones', async () => {
    appState.value = appWith();
    projects.value = [project({ id: 'p1', name: 'Proyecto Demo', path: '/w/demo' })];
    const mother = summaryOf({ id: 'madre', name: 'madre', projectPath: '/w/demo', state: 'running', busySince: Date.now() - 1000 });
    const child = ask('hija', 'hija');
    sessions.value = [mother, { ...child, parentId: 'madre' }];
    server.routes['GET /api/sessions/hija'] = { summary: { ...child, parentId: 'madre' }, items: [], seq: 1 };
    server.routes['GET /api/sessions/madre'] = { summary: mother, items: [], seq: 1 };
    await at('#/session/hija?from=inbox');
    await draw(h(SessionsWorkspace, {}));
    assert.ok(box.querySelector('.bt-sessions-col'), 'Sesiones, with its column');
    assert.match(text(box.querySelector('a.bt-session-back')), /‹\s*Te toca/);
    const toMother = [...box.querySelectorAll<HTMLButtonElement>('.bt-session-pane button')].find((b) => text(b).includes('madre'));
    assert.ok(toMother, 'the link to its coordinator');
    await act(async () => { toMother!.click(); });
    await settle();
    assert.equal(location.hash, '#/session/madre', 'no origin');
    await draw(h(SessionsWorkspace, {}));
    assert.ok(box.querySelector('.bt-sessions-col'), 'Sesiones, with its column');
  });
});
