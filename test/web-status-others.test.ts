import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { RoutineView } from '../src/shared/api.ts';

/** Estado's line of other Battutas on this computer, as the page says it. */
fakeServer({ ...EMPTY_STATE_ROUTES });

test('Estado\'s line: none, not known, and each one, another account\'s without its folder', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const { otherInstancesLine } = await import('../web/src/screens/Status.tsx');
  const now = Date.UTC(2026, 10, 16, 12);
  assert.equal(otherInstancesLine({ state: 'hidden' }, 'es', now), null);
  assert.deepEqual(otherInstancesLine({ state: 'none' }, 'es', now), { detail: 'Ninguna', tone: 'ok' });
  assert.deepEqual(otherInstancesLine({ state: 'unknown' }, 'es', now), { detail: 'No se pudo comprobar', tone: 'off' });
  const line = otherInstancesLine({ state: 'found', items: [
    { pid: 1, mine: true, since: now - 60_000, folder: '/Users/ana/battuta' },
    { pid: 2, mine: true, since: now - 60_000, folder: '/x/versions/0.3.0/app', version: '0.3.0' },
    { pid: 3, mine: false, since: now - 60_000, folder: null },
  ] }, 'es', now)!;
  assert.equal(line.tone, 'warn');
  assert.match(line.detail, /^En \/Users\/ana\/battuta, desde el .* · La versión 0\.3\.0 descargada por la app, desde el .* · Una de otra cuenta de este equipo, desde el /);
  assert.match(line.fix ?? '', /^3 más en marcha/);
  const one = otherInstancesLine({ state: 'found', items: [{ pid: 1, mine: true, since: null, folder: null }] }, 'es', now)!;
  assert.equal(one.fix, 'Una más en marcha: ocupa memoria y su puerto. Si no la usas, ciérrala desde donde la abriste.', 'one, in the singular');
});

test('Estado\'s line while sessions.json cannot be written: since when, and what to do by its reason', async () => {
  const { appState, t } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const { sessionsNotSavedLine } = await import('../web/src/status-lines.ts');
  const tr = t.value;
  const at = Date.UTC(2026, 10, 16, 12);
  const full = sessionsNotSavedLine({ at, code: 'ENOSPC' }, 'es');
  assert.match(full.detail, /^No se puede guardar desde el /);
  assert.equal(full.fix, tr('status.sessionsNotSavedFull'));
  assert.equal(sessionsNotSavedLine({ at, code: 'EACCES' }, 'es').fix, tr('status.sessionsNotSavedDenied'));
  assert.equal(sessionsNotSavedLine({ at, code: 'EIO' }, 'es').fix, tr('status.sessionsNotSavedOther'));
});

test('Estado\'s line when the data folder\'s lock was taken from another machine: which one, and that a deploy needs nothing', async () => {
  const { appState, t } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const tr = t.value;
  const { lockTakenLine } = await import('../web/src/status-lines.ts');
  const line = lockTakenLine({ host: 'contenedor-viejo', at: Date.UTC(2026, 10, 20, 9) }, 'es');
  assert.match(line.detail, /contenedor-viejo/);
  assert.equal(line.fix, tr('status.lockOtherHostFix'));
  assert.match(line.fix, /desplegar o recrear/, 'a normal deploy is told there is nothing to do');
});

test('Estado\'s line for the records kept aside: how many of each', async () => {
  const { appState, t } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const tr = t.value;
  const { dataAsideLine } = await import('../web/src/status-lines.ts');
  assert.equal(dataAsideLine({ sessions: 2, routines: 0 }).detail, 'Sesiones: 2');
  assert.equal(dataAsideLine({ sessions: 1, routines: 3 }).detail, 'Sesiones: 1 · Rutinas: 3');
  assert.equal(dataAsideLine({ sessions: 0, routines: 1 }).fix, tr('status.dataAsideFix'));
  assert.notEqual(tr('status.buildersUnread'), 'status.buildersUnread', 'the line of a builders.json not read has its text');
});

test('Estado\'s lines for routines that will not start: one per reason, with count and names, and each line counts as a warning, as it is shown in «Por resolver»', async () => {
  const { appState, t } = await import('../web/src/store.ts');
  const { blockedRoutinesLines } = await import('../web/src/status-lines.ts');
  const { routinesView } = await import('../web/src/routines.ts');
  const { warningCount } = await import('../web/src/warnings.ts');
  const { setProviders } = await import('../web/src/models.ts');
  const before = appState.value;
  const prev = routinesView.value;
  const r = (id: string, name: string, over: Partial<RoutineView> = {}): RoutineView => ({ id, name, projectPath: '/w', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems', paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [], ...over });
  try {
    appState.value = stateOf({ lang: 'es', ready: [], claudeCode: { on: true, chosen: true, forced: false }, opencode: { on: true, allowed: true, why: 'allowed', ready: false, freeModels: false } });
    setProviders([]);
    const list = [
      ...['A', 'B', 'C', 'D', 'E', 'F'].map((name, i) => r(`r${i}`, name)),
      ...['G', 'H', 'I'].map((name, i) => r(`o${i}`, name, { assistant: 'opencode' })),
      r('p', 'Pausada', { paused: true }),
    ];
    routinesView.value = { routines: list, scheduled: [], proposals: [], attention: [] };
    const lines = blockedRoutinesLines(list);
    assert.equal(lines.length, 2);
    assert.equal(lines[0]!.name, t.value('routines.reason.assistantNotReady'));
    assert.match(lines[0]!.detail, /^6 rutinas: «A», «B», «C», «D», «E» y 1 más$/);
    assert.equal(lines[0]!.fix, t.value('routines.blockedFixNotReady'));
    assert.equal(lines[0]!.action?.kind, 'settings');
    assert.equal(lines[1]!.name, t.value('routines.reason.noModel'));
    assert.match(lines[1]!.detail, /^3 rutinas: «G», «H» y «I»$/);
    assert.equal(lines[1]!.action?.kind, 'settings');
    assert.equal(warningCount(), 2, 'what «Por resolver» shows is what counts');
  } finally {
    appState.value = before;
    routinesView.value = prev;
  }
});

test('Estado\'s title: «casi lista» only when no session can start; a warning that leaves it working says it works', async () => {
  const { appState, t } = await import('../web/src/store.ts');
  const { statusTitle } = await import('../web/src/screens/Status.tsx');
  for (const lang of ['es', 'en'] as const) {
    appState.value = stateOf({ lang });
    const tr = t.value;
    assert.equal(tr(statusTitle(stateOf({ lang }), 0)), lang === 'es' ? 'Battuta está lista' : 'Battuta is ready');
    assert.equal(tr(statusTitle(stateOf({ lang }), 1)), lang === 'es' ? 'Battuta funciona' : 'Battuta is working', 'one warning, nothing blocked');
    assert.equal(tr(statusTitle(stateOf({ lang, blocked: true }), 1)), lang === 'es' ? 'Battuta está casi lista' : 'Battuta is almost ready', 'no assistant can answer yet');
  }
  appState.value = stateOf({ lang: 'es' });
});

test('Estado\'s line of the worktree cleanup in a test mode nobody chose: offered the real mode, with Ajustes › Limpieza', async () => {
  const { appState, t } = await import('../web/src/store.ts');
  const { cleanupOfferLine } = await import('../web/src/status-lines.ts');
  for (const lang of ['es', 'en'] as const) {
    appState.value = stateOf({ lang });
    const tr = t.value;
    assert.equal(cleanupOfferLine(undefined), null, 'nothing to offer');
    const line = cleanupOfferLine(true)!;
    assert.equal(line.detail, tr('status.cleanupOfferTest'));
    assert.equal(line.tone, 'off', 'an offer, not a warning');
    assert.match(line.fix ?? '', lang === 'es' ? /Ajustes › Avanzado › Limpieza/ : /Settings › Advanced › Cleanup/);
    assert.deepEqual(line.action, { kind: 'settings', label: 'rail.settings', section: 'cleanup' });
  }
});
