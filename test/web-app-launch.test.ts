import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, summaryOf, failure, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView } from '../src/shared/api.ts';

/**
 * A session an app's screen opens through its door (docs/spec.md, «Aplicaciones»): made as the launch
 * box makes one, with the person's permission mode, known to the page before it opens; a refusal of
 * its project's limits said in their own words, never thrown. And the launch box of one of its
 * projects with a first message written. Made-up data only.
 */
const server = fakeServer({ ...EMPTY_STATE_ROUTES });
const { appState } = await import('../web/src/store.ts');
const { defaults } = await import('../web/src/models.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { launchDraft } = await import('../web/src/launch-draft.ts');
const { launchSession, openLaunchBox } = await import('../web/src/app-kit/index.ts');

const own = { id: 'p-own', path: '/datos/Ejemplos/uno', name: 'Uno', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0, app: 'example' } as unknown as ProjectView;

beforeEach(() => {
  appState.value = stateOf({ lang: 'es', ready: ['claude-code'] });
  defaults.value = { model: 'claude/opus-4-6', effort: 'high', ultracode: false, permissionMode: 'acceptEdits', allowBypass: false, favorites: [] };
  projects.value = [];
  sessions.value = [];
  server.calls.length = 0;
  server.routes['GET /api/projects'] = [own];
  server.routes['GET /api/sessions/s-1'] = { summary: summaryOf({ id: 's-1', projectPath: own.path, cwd: own.path }), items: [], seq: 1 };
});

test('launchSession: made as the launch box does, known to the page before it opens', async () => {
  server.routes['POST /api/sessions'] = { id: 's-1' };
  assert.deepEqual(await launchSession({ cwd: own.path, text: 'Empieza', name: 'Caso uno', model: 'claude/haiku-4-5' }), { id: 's-1' });
  assert.deepEqual(server.to('POST /api/sessions')[0]!.body, { cwd: own.path, text: 'Empieza', name: 'Caso uno', permissionMode: 'acceptEdits', model: 'claude/haiku-4-5' });
  assert.ok(sessions.value.some((s) => s.id === 's-1'), 'in the list of sessions');
  assert.ok(projects.value.some((p) => p.path === own.path), 'its project known');
});

test('launchSession: a refusal of its project\'s limits in their own words; nothing thrown', async () => {
  server.routes['POST /api/sessions'] = failure(409, 'limits-model', { allowed: ['claude/haiku-4-5'] });
  const r = await launchSession({ cwd: own.path, text: 'Empieza', name: 'Caso uno' });
  assert.ok('why' in r && /claude\/haiku-4-5/.test(r.why), JSON.stringify(r));
  server.routes['POST /api/sessions'] = failure(500, 'boom');
  const other = await launchSession({ cwd: own.path, text: 'Empieza', name: 'Caso uno' });
  assert.ok('why' in other && other.why.length > 0);
});

test('openLaunchBox: the launch box of its project with the message written; a project the page does not know, false', async () => {
  assert.equal(await openLaunchBox({ projectPath: own.path, text: 'Revisa los documentos' }), true);
  assert.deepEqual(launchDraft.value, { projectId: own.id, text: 'Revisa los documentos' });
  assert.equal(location.hash, `#/new/${own.id}`);
  assert.equal(await openLaunchBox({ projectPath: '/otro', text: 'x' }), false);
});
