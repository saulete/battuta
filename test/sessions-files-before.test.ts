import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { tempDir } from './helpers.ts';

/**
 * sessions.json and seen.json as the session manager wrote them before its loading and saving
 * moved to `session-runtime/persist.ts` (`test/fixtures/sessions-before/`): every part of both
 * files at once (open, closed and archived records, a held queue, a session let go and an old one,
 * an archived outside session, entries kept aside, a damaged copy, a restart that closed, seen and
 * «Para luego»). They read the same, and written again they come out byte for byte the same.
 */

const FIXTURES = join(import.meta.dirname, 'fixtures', 'sessions-before');
const NOW = 1_765_000_000_000;
const DAY = 864e5;
const OPEN = '11111111-1111-4111-8111-111111111111';
const CLOSED = '22222222-2222-4222-8222-222222222222';
const ARCHIVED = '33333333-3333-4333-8333-333333333333';
const ASIDE = '44444444-4444-4444-8444-444444444444';
const LET_GO = '55555555-5555-4555-8555-555555555555';
const OUT_ARCH = '66666666-6666-4666-8666-666666666666';
const OLD_LET_GO = '77777777-7777-4777-8777-777777777777';
const GONE = '88888888-8888-4888-8888-888888888888';
const P = '/srv/proyectos/informe';

async function manager(dir: string) {
  const rules = new PermissionRules(dir);
  await rules.load();
  return new SessionManager({
    engine: new FakeEngine(), home: dir, rules, notify: () => {}, env: {}, claudePath: undefined,
    appVersion: '0', publish: () => {}, newId: () => '00000000-0000-4000-8000-000000000001',
    t: makeT('es'), catalogModels: () => [], now: () => NOW,
  });
}

const text = (dir: string, name: string) => readFile(join(dir, name), 'utf8');

test('sessions.json and seen.json written before read the same, and written again come out identical', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    for (const f of ['sessions.json', 'seen.json']) await copyFile(join(FIXTURES, f), join(dir, f));
    const m = await manager(dir);
    assert.equal(await m.load(), false, 'entries kept aside and a damaged copy: not clean');
    assert.equal(m.fileLostAtStart(), false);

    const open = m.view(OPEN)!.summary;
    assert.equal(open.state, 'dormant');
    assert.equal(open.status, 'open');
    assert.equal(open.modelRef, 'claude/sonnet');
    assert.equal(open.effort, 'high');
    assert.equal(open.lastText, 'Hecho: el informe está listo.');
    assert.equal(open.unseen, false, 'seen after its last turn');
    assert.equal(open.unansweredSince, NOW - DAY + 5000, 'in «Para luego»');
    assert.deepEqual(open.queue.map((q) => [q.id, q.held, q.heldBy]), [['q1', true, 'stop'], ['q2', true, 'restart']]);
    const closed = m.view(CLOSED)!.summary;
    assert.equal(closed.status, 'closed');
    assert.equal(closed.unansweredSince, null);
    const archived = m.view(ARCHIVED)!.summary;
    assert.equal(archived.status, 'archived');
    assert.equal(archived.assistant, 'opencode');

    assert.equal(m.view(ASIDE), null, 'a record this version does not read stays aside');
    assert.deepEqual([...m.asideIds()], [ASIDE]);
    assert.deepEqual([...m.keptAsideSessionIds()], [ASIDE]);
    assert.equal(m.hasSessionsAside(), true);
    assert.deepEqual(m.handedOutIds(), [LET_GO]);
    assert.deepEqual(m.handedOutOf(LET_GO)?.custody, [{ from: NOW - 5 * DAY, to: NOW - 3 * DAY }]);
    assert.equal(m.outsideArchivedAt(OUT_ARCH), NOW - DAY);
    assert.deepEqual(m.damage(), { copy: '/srv/battuta/sessions.json.broken-1', at: NOW - 2 * DAY });
    assert.equal(m.afterClose(10)?.at, NOW - 60_000, 'the restart that closed is remembered');

    // Both written again: not a byte moves.
    await m.shutdown(0, true);
    assert.equal(await text(dir, 'sessions.json'), await text(FIXTURES, 'sessions.json'));
    assert.equal(await text(dir, 'seen.json'), await text(FIXTURES, 'seen.json'));
  } finally { await cleanup(); }
});

test('an older version’s files are read and written as the fixtures were', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    // What an older version left: a queue item only waiting, a session let go 40 days ago, a record
    // of an assistant this version does not know, seen.json without the mark and with ids gone.
    const rec = (id: string, extra: Record<string, unknown>) => ({
      id, projectPath: P, cwd: P, name: `Informe ${id.slice(0, 1)}`, nameSource: 'user', assistant: 'claude-code', permissionMode: 'default',
      status: 'closed', origin: 'battuta', totalCostUsd: 0.25, createdAt: NOW - 3 * DAY, updatedAt: NOW - 2 * DAY, ...extra,
    });
    await writeFile(join(dir, 'sessions.json'), JSON.stringify({
      version: 1,
      sessions: [
        rec(OPEN, { status: 'open', model: 'claude/sonnet', effort: 'high', lastTurnAt: NOW - DAY, lastText: 'Hecho: el informe está listo.', lastTurnOk: true }),
        rec(CLOSED, { closedAt: NOW - DAY, model: 'opus', lastTurnAt: NOW - 2 * DAY }),
        rec(ARCHIVED, { status: 'archived', closedAt: NOW - 2 * DAY, assistant: 'opencode', assistantSessionId: 'ses_abc', model: 'opencode-go/glm-5' }),
        rec(ASIDE, { assistant: 'gemini-cli' }),
      ],
      queues: {
        [OPEN]: [
          { id: 'q1', text: 'tras parar', held: true, heldBy: 'stop', createdAt: NOW - DAY },
          { id: 'q2', text: 'esperaba', held: false, createdAt: NOW - DAY + 1 },
        ],
      },
      handedOut: {
        [LET_GO]: { name: 'En la terminal', cwd: P, at: NOW - 3 * DAY, draft: 'borrador', settings: { assistant: 'claude-code', model: 'sonnet' }, custody: [{ from: NOW - 5 * DAY, to: NOW - 3 * DAY }] },
        [OLD_LET_GO]: { name: 'Hace mucho', cwd: P, at: NOW - 40 * DAY, settings: {}, custody: [] },
      },
      outsideArchived: { [OUT_ARCH]: { at: NOW - DAY, projectPath: P } },
      broken: [{ kind: 'note', entry: { odd: true } }],
      damaged: { copy: '/srv/battuta/sessions.json.broken-1', at: NOW - 2 * DAY },
      restartDone: { id: 'r1', at: NOW - 60_000, kind: 'close' },
    }));
    await writeFile(join(dir, 'seen.json'), JSON.stringify({
      version: 1,
      seen: { [OPEN]: NOW - DAY + 5000, [CLOSED]: NOW - DAY, [GONE]: NOW - 9 * DAY },
      unanswered: { [OPEN]: NOW - DAY + 5000, [GONE]: NOW - 2 * DAY, [CLOSED]: NOW - 10 * DAY },
    }));
    const m = await manager(dir);
    await m.load();
    await m.shutdown(0, true);
    // The same data as the fixtures (a key written last on the first save moves on the next one).
    for (const f of ['sessions.json', 'seen.json']) {
      assert.deepEqual(JSON.parse(await text(dir, f)), JSON.parse(await text(FIXTURES, f)), f);
    }
  } finally { await cleanup(); }
});
