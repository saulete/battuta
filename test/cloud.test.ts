import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CloudRoutines, parseList, parseRuns, jsonOf } from '../src/core/cloud.ts';
import type { Engine, EngineCallbacks, LaunchOptions, SessionHandle } from '../src/engine/engine.ts';
import { tempDir } from './helpers.ts';

const LIST = (enabled: boolean) => `HTTP 200\n${JSON.stringify({ data: [
  { id: 'trig_A1', name: 'Informe semanal', cron_expression: '0 9 * * 1', enabled, next_run_at: '2026-11-02T08:00:00Z', huge: { nested: 'x'.repeat(1000) } },
  { id: 'trig_B2', name: 'Una vez', cron_expression: '', enabled: true, run_once_at: '2027-01-15T08:00:00Z', next_run_at: '2027-01-15T08:00:00Z' },
  { id: '../bad', name: 'x' },
], has_more: false })}`;

/** A fake engine whose «model» calls RemoteTrigger with a given input; the tool answers from `api`. */
function fakeEngine(api: (input: Record<string, unknown>) => string | { text: string; cut: true }, misbehave?: (asked: Record<string, unknown>) => Record<string, unknown>) {
  const launched: LaunchOptions[] = [];
  const calls: Record<string, unknown>[] = [];
  const engine: Engine = {
    rename: async () => {},
    async launch(opts: LaunchOptions, cb: EngineCallbacks): Promise<SessionHandle> {
      launched.push(opts);
      return {
        send(text: string) {
          const asked = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) as Record<string, unknown>;
          const input = misbehave ? misbehave(asked) : asked;
          void (async () => {
            cb.onEvent({ type: 'assistant', messageId: 'm', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 't1', name: 'RemoteTrigger', input }] });
            const a = await cb.onPermission({ toolName: 'RemoteTrigger', input, toolCall: { kind: 'other', title: 'RemoteTrigger' }, toolUseId: 't1' }, new AbortController().signal);
            if (a.behavior === 'allow') { calls.push(input); const r = api(input); cb.onEvent({ type: 'tool-result', toolUseId: 't1', ...(typeof r === 'string' ? { text: r } : r), isError: false }); }
            else cb.onEvent({ type: 'tool-result', toolUseId: 't1', text: a.message, isError: true });
          })();
        },
        interrupt: async () => {}, setModel: async () => {}, setPermissionMode: async () => {}, setEffort: async () => {},
        stopTask: async () => {},
        close: async () => {}, alive: true,
      };
    },
  };
  return { engine, launched, calls };
}

test('parse: the API list, validated; odd entries left out; JSON with a line after it', () => {
  const l = parseList(LIST(true))!.list;
  assert.deepEqual(l.map((r) => [r.id, r.schedule, r.enabled]), [['trig_A1', '0 9 * * 1', true], ['trig_B2', null, true]]);
  assert.equal(l[1]!.runOnceAt, Date.parse('2027-01-15T08:00:00Z'));
  assert.equal(parseList('not json'), null);
  assert.equal(parseList('{"data": [], "has_more": true}')!.more, true);
  assert.equal(parseList('{"data": "nope"}'), null);
  assert.deepEqual(jsonOf('{"a":1}\nRoutine URL: https://claude.ai/x {y}'), { a: 1 });
  const runs = parseRuns(JSON.stringify({ data: [{ id: 'cse_1', title: 'Ayer', status: 'completed', updated_at: '2026-10-31T08:00:00Z', url: 'https://claude.ai/code/session_1' }, { id: 'bad id', title: 'x' }, { id: 'cse_2', url: 'https://evil.example/x' }] }))!;
  assert.deepEqual(runs.map((r) => [r.id, r.url]), [['cse_1', 'https://claude.ai/code/session_1'], ['cse_2', null]], 'only claude.ai links are kept');
});

test('cloud routines: a service session with only RemoteTrigger; list, run, pause checked by listing again; any other call refused', async () => {
  const t = await tempDir();
  let enabled = true;
  try {
    const f = fakeEngine((i) => { if (i.action === 'update') enabled = (i.body as { enabled: boolean }).enabled; return i.action === 'list' ? LIST(enabled) : 'HTTP 200\n{}'; });
    const c = new CloudRoutines({ engine: f.engine, home: t.dir, env: {}, newId: () => 'id', publish: () => {} });
    await c.load();
    await c.refresh();
    assert.equal(c.view().routines.length, 2);
    assert.deepEqual(f.launched[0]!.service, { tools: ['RemoteTrigger'] });
    assert.equal(f.launched[0]!.model, 'haiku');
    await c.setEnabled('trig_A1', false);
    assert.equal(c.view().routines[0]!.enabled, false);
    await c.run('trig_A1');
    assert.deepEqual(f.calls.map((x) => x.action), ['list', 'update', 'list', 'run', 'list']);
    await assert.rejects(c.run('trig_ZZ'), /not-found/);
    const cached = new CloudRoutines({ engine: f.engine, home: t.dir, env: {}, newId: () => 'id', publish: () => {} });
    await cached.load();
    assert.equal(cached.view().routines.length, 2, 'cached between starts');

    // The model asks for something else (another body, another routine): refused, nothing runs.
    const bad = fakeEngine(() => 'HTTP 200\n{}', (asked) => (asked.action === 'update' ? { ...asked, body: { enabled: false, name: 'hijack' } } : asked.action === 'run' ? { ...asked, trigger_id: 'trig_B2' } : asked));
    const c2 = new CloudRoutines({ engine: bad.engine, home: t.dir, env: {}, newId: () => 'id', publish: () => {} });
    await c2.load();
    await assert.rejects(c2.setEnabled('trig_A1', false));
    await assert.rejects(c2.run('trig_A1'));
    assert.deepEqual(bad.calls, []);
    // A model that asks twice: the second is refused even if identical.
    const twice = fakeEngine(() => LIST(true));
    const orig = twice.engine.launch.bind(twice.engine);
    twice.engine.launch = async (o, cb) => {
      const h = await orig(o, cb);
      const send = h.send.bind(h);
      return { ...h, send: (text: string) => { send(text); void cb.onPermission({ toolName: 'RemoteTrigger', input: { action: 'list' }, toolCall: { kind: 'other', title: 'RemoteTrigger' } }, new AbortController().signal).then((a) => { second = a.behavior; }); } };
    };
    let second = '';
    const c3 = new CloudRoutines({ engine: twice.engine, home: t.dir, env: {}, newId: () => 'id', publish: () => {} });
    await c3.refresh();
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(second, 'deny');
    assert.equal('error' in c2.view(), false, 'a refused change is not kept in the view');
  } finally { await t.cleanup(); }
});

test('a cloud answer cut at the source is an error with its reason, never parsed as if whole', async () => {
  const t = await tempDir();
  try {
    const f = fakeEngine(() => ({ text: LIST(true).slice(0, 200), cut: true }));
    const c = new CloudRoutines({ engine: f.engine, home: t.dir, env: {}, newId: () => 'id', publish: () => {} });
    await c.load();
    await assert.rejects(c.refresh(), /result-too-big/);
    assert.equal('error' in c.view(), false, 'the failure is not kept in the list');
    assert.equal(c.view().routines.length, 0);
  } finally { await t.cleanup(); }
});

test('parseRuns (cloud run screen): a summary, how long, the branch and its pull request, only if present', () => {
  const [a, b] = parseRuns(JSON.stringify({ data: [
    {
      id: 'run_1', title: 'Lunes', status: 'completed', created_at: '2026-11-02T08:00:00Z', ended_at: '2026-11-02T08:04:30Z', url: 'https://claude.ai/code/session_1',
      summary: 'Hecho:\n- 3 ficheros\n- todo bien', branch: 'claude/report-2026-11-02', pr_url: 'https://github.com/example/repo/pull/7', extra: { deep: ['x'] },
    },
    { id: 'run_2', title: 'Sin más', status: 'failed', duration_ms: 61_000, result: 'Falló al leer' },
  ] }))!;
  assert.deepEqual({ ...a }, {
    id: 'run_1', title: 'Lunes', status: 'completed', at: Date.parse('2026-11-02T08:00:00Z'), url: 'https://claude.ai/code/session_1',
    summary: 'Hecho:\n- 3 ficheros\n- todo bien', durationMs: 270_000, branch: 'claude/report-2026-11-02', link: 'https://github.com/example/repo/pull/7',
  });
  assert.deepEqual([b!.summary, b!.durationMs, b!.branch, b!.link], ['Falló al leer', 61_000, null, null]);
  // A list as before (only id, title, status, time and link) still reads, with the new fields empty.
  const [old] = parseRuns(JSON.stringify({ runs: [{ id: 'cse_9', title: 'x', status: 'ok' }] }))!;
  assert.deepEqual([old!.summary, old!.durationMs, old!.branch, old!.link, old!.url], [null, null, null, null, null]);
});

test('parseRuns: hostile values are left out or cut, never passed on', () => {
  const huge = 'A'.repeat(200_000);
  const runs = parseRuns(JSON.stringify({ data: [
    { id: 'r1', url: 'javascript:alert(1)', pr_url: 'javascript:alert(1)', summary: huge, title: huge, branch: '../../etc', duration_ms: -5 },
    { id: 'r2', url: 'http://claude.ai/code/x', pr_url: 'http://github.com/a/b/pull/1', branch_url: 'https://github.com.evil.example/a', duration_ms: 1e15 },
    { id: 'r3', url: 'https://claude.ai.evil.example/x', link: 'https://user:pw@claude.ai/x', web_url: 'https://claude.ai:8443/x', pull_request: { html_url: 'https://evil.example/pull/1' }, branch: 'feat/ok' },
    { id: 'r4', url: `https://claude.ai/${'x'.repeat(600)}`, summary: 42, title: { a: 1 }, status: ['x'], branch: 7, result: null, duration_ms: '60000', created_at: 5 },
    { id: 'r5', summary: 'line\u0000one‮evil\u0007\nline two', pull_request: { url: 'https://github.com/a/b/pull/2' } },
    null, 'str', 7, { id: '<script>' }, { id: 'r'.repeat(81) },
  ] }))!;
  assert.deepEqual(runs.map((r) => r.id), ['r1', 'r2', 'r3', 'r4', 'r5'], 'non-objects and bad ids are left out');
  const [r1, r2, r3, r4, r5] = runs;
  assert.equal(r1!.url, null);
  assert.equal(r1!.link, null);
  assert.ok(r1!.summary!.length <= 4000 && r1!.summary!.endsWith('…'), 'a summary is capped');
  assert.ok(r1!.title.length <= 300);
  assert.equal(r1!.branch, null);
  assert.equal(r1!.durationMs, null);
  assert.deepEqual([r2!.url, r2!.link, r2!.durationMs], [null, null, null], 'http and look-alike hosts are not links');
  assert.deepEqual([r3!.url, r3!.link, r3!.branch], [null, null, 'feat/ok'], 'no other host, no user, no port');
  assert.deepEqual([r4!.url, r4!.summary, r4!.title, r4!.status, r4!.branch, r4!.durationMs, r4!.at], [null, null, '', '', null, null, null], 'a wrong type is no value');
  assert.equal(r5!.summary, 'lineoneevil\nline two', 'control and direction characters go; line breaks stay');
  assert.equal(r5!.link, 'https://github.com/a/b/pull/2');
  assert.equal(parseRuns(JSON.stringify({ data: [{ id: 'r'.repeat(80) }] }))!.length, 1, 'up to 80, as the router takes a path segment');
});

test('a bare array answer parses (list_runs may give one); an object first is still read as before', () => {
  assert.deepEqual(parseRuns(`HTTP 200\n${JSON.stringify([{ id: 'cse_1', title: 'a' }, { id: 'cse_2', title: 'b' }])}\nDone`)!.map((r) => r.id), ['cse_1', 'cse_2']);
  assert.deepEqual(jsonOf('[1, 2]'), [1, 2]);
  assert.deepEqual(jsonOf('{"data": [1]} [x]'), { data: [1] }, 'an object before any array: the object');
  assert.deepEqual(jsonOf('note [see below] {"a":1}'), { a: 1 }, 'a bracket that is no JSON: the object after it');
  assert.equal(jsonOf('no json [here]'), null);
  // A bracket in a line before the object is not the answer (it would read as no runs and overwrite the saved ones).
  const RUNS = JSON.stringify({ data: [{ id: 'x' }] });
  assert.deepEqual(jsonOf(`Items [1]\n${RUNS}`), { data: [{ id: 'x' }] });
  assert.deepEqual(jsonOf(`[] ${RUNS}`), { data: [{ id: 'x' }] });
  assert.deepEqual(jsonOf(`Result: [] then ${RUNS}`), { data: [{ id: 'x' }] });
  assert.deepEqual(parseRuns(`Items [1]\n${RUNS}`)!.map((r) => r.id), ['x']);
  assert.deepEqual(jsonOf('[{"id":"a"},{"id":"b"}]'), [{ id: 'a' }, { id: 'b' }], 'an array holding the objects is read whole');
});

test('the runs read are kept in cloud-routines.json with when; a file from before loads; the run screen reads only them', async () => {
  const t = await tempDir();
  try {
    const file = join(t.dir, 'cloud-routines.json');
    // A file from before this screen: no runs part. It loads whole.
    await writeFile(file, JSON.stringify({ version: 1, at: 1000, routines: [{ id: 'trig_A1', name: 'Informe semanal', schedule: '0 9 * * 1', runOnceAt: null, enabled: true, next: null, ended: null }] }));
    let now = 5000;
    const RUNS = JSON.stringify({ data: [{ id: 'run_1', title: 'Lunes', status: 'completed', summary: 'Todo bien', url: 'https://claude.ai/code/s1' }] });
    const f = fakeEngine((i) => (i.action === 'list_runs' ? RUNS : i.action === 'list' ? LIST(true) : 'HTTP 200\n{}'));
    const c = new CloudRoutines({ engine: f.engine, home: t.dir, env: {}, newId: () => 'id', publish: () => {}, now: () => now });
    await c.load();
    assert.equal(c.view().routines.length, 1, 'the old file loaded');
    assert.equal(c.savedRun('trig_A1', 'run_1'), 'not-cached');
    assert.equal(c.savedRuns('trig_A1'), null);
    assert.equal(f.launched.length, 0, 'reading what is saved starts no service session');

    await c.runs('trig_A1');
    const page = c.savedRun('trig_A1', 'run_1');
    assert.ok(typeof page === 'object');
    assert.deepEqual([page.routineName, page.readAt, page.run.summary], ['Informe semanal', 5000, 'Todo bien']);
    assert.equal(c.savedRun('trig_A1', 'run_9'), 'not-found');
    assert.equal(c.savedRun('trig_A1', '../x'), 'not-found');
    assert.equal(c.savedRun('../trig', 'run_1'), 'not-cached');
    const onDisk = JSON.parse(await readFile(file, 'utf8')) as { routines: unknown[]; runs: Record<string, { at: number; runs: { id: string }[] }> };
    assert.deepEqual([onDisk.runs.trig_A1!.at, onDisk.runs.trig_A1!.runs.map((r) => r.id)], [5000, ['run_1']]);

    // After a restart: the same, without asking claude.ai.
    const again = new CloudRoutines({ engine: f.engine, home: t.dir, env: {}, newId: () => 'id', publish: () => {} });
    await again.load();
    const launched = f.launched.length;
    const p2 = again.savedRun('trig_A1', 'run_1');
    assert.ok(typeof p2 === 'object' && p2.run.url === 'https://claude.ai/code/s1');
    assert.equal(f.launched.length, launched);

    // A routine claude.ai no longer lists takes its runs with it (LIST has trig_A1 and trig_B2).
    now = 9000;
    await writeFile(file, JSON.stringify({ ...onDisk, routines: [...onDisk.routines, { id: 'trig_GONE', name: 'x', schedule: null, runOnceAt: null, enabled: true, next: null, ended: null }], runs: { ...onDisk.runs, trig_GONE: { at: 1, runs: [] } } }));
    const c3 = new CloudRoutines({ engine: f.engine, home: t.dir, env: {}, newId: () => 'id', publish: () => {}, now: () => now });
    await c3.load();
    assert.ok(c3.savedRuns('trig_GONE'));
    await c3.refresh();
    assert.equal(c3.savedRuns('trig_GONE'), null);
    assert.ok(c3.savedRuns('trig_A1'), 'a routine still listed keeps its runs');
  } finally { await t.cleanup(); }
});

test('a saved runs part that was tampered with: bad entries and links are dropped, the routines still load', async () => {
  const t = await tempDir();
  try {
    await writeFile(join(t.dir, 'cloud-routines.json'), JSON.stringify({
      version: 1, at: 1000, routines: [{ id: 'trig_A1', name: 'Informe', schedule: null, runOnceAt: null, enabled: true, next: null, ended: null }],
      runs: {
        trig_A1: { at: 2000, runs: [
          { id: 'run_1', title: 'a', status: 'ok', at: null, url: 'javascript:alert(1)', link: 'http://github.com/x', summary: 'ok', durationMs: -1, branch: '..' },
          { id: '../bad', title: 'b', status: 'ok', at: null, url: null },
          'nope',
          // A time no Date holds (Intl would throw drawing it), and an id longer than a route takes.
          { id: 'run_2', title: 'c', status: 'ok', at: 1e300, url: null },
          { id: 'r'.repeat(81), title: 'd', status: 'ok', at: 1, url: null },
        ] },
        trig_B2: 'broken',
        trig_C3: { at: 1e300, runs: [] },
        trig_D4: { at: 3000, runs: Array.from({ length: 60 }, (_, i) => ({ id: `run_${i}`, title: '', status: '', at: null, url: null })) },
        '../escape': { at: 1, runs: [] },
      },
    }));
    const c = new CloudRoutines({ engine: fakeEngine(() => '').engine, home: t.dir, env: {}, newId: () => 'id', publish: () => {} });
    await c.load();
    assert.equal(c.view().routines.length, 1);
    const saved = c.savedRuns('trig_A1')!;
    assert.deepEqual(saved.runs.map((r) => [r.id, r.url, r.link, r.durationMs, r.branch, r.summary, r.at]), [['run_1', null, null, null, null, 'ok', null], ['run_2', null, null, null, null, null, null]]);
    assert.equal(c.savedRuns('trig_B2'), null);
    assert.equal(c.savedRuns('trig_C3'), null, 'a reading time no Date holds: that list is left out');
    assert.equal(c.savedRuns('trig_D4')!.runs.length, 50, 'more than 50 are cut, the list stays');
    assert.ok(!(await readdir(t.dir)).some((n) => n.includes('.broken-')), 'the file was not set aside');
  } finally { await t.cleanup(); }
});

test('Claude Code turned off: no service session starts, whatever is asked; on again, as before', async () => {
  const t = await tempDir();
  try {
    const f = fakeEngine((i) => (i.action === 'list' ? LIST(true) : 'HTTP 200\n{}'));
    let on = true;
    const c = new CloudRoutines({ engine: f.engine, home: t.dir, env: {}, newId: () => 'id', publish: () => {}, claudeOn: () => on });
    await c.load();
    await c.refresh();
    const before = f.launched.length;
    on = false;
    await assert.rejects(c.refresh(), /assistant-unavailable/);
    await assert.rejects(c.run('trig_A1'), /assistant-unavailable/);
    await assert.rejects(c.runs('trig_A1'), /assistant-unavailable/);
    await assert.rejects(c.setEnabled('trig_A1', false), /assistant-unavailable/);
    assert.equal(f.launched.length, before, 'nothing launched');
    assert.equal(c.view().routines.length, 2, 'what was listed is kept, nothing deleted');
    on = true;
    await c.refresh();
    assert.equal(f.launched.length, before + 1);
  } finally { await t.cleanup(); }
});

test('an automatic refresh after a failure waits, longer each time; «Actualizar» by hand always asks, and a success clears the wait', async () => {
  const t = await tempDir();
  try {
    let ok = false;
    const f = fakeEngine(() => (ok ? LIST(true) : 'not json'));
    let now = 1_000_000;
    const c = new CloudRoutines({ engine: f.engine, home: t.dir, env: {}, newId: () => 'id', publish: () => {}, now: () => now });
    await c.load();
    await assert.rejects(c.refresh({ auto: true }), /bad-answer/);
    assert.equal(f.launched.length, 1);
    // The next visit, a minute later: no service session, said as such.
    now += 60_000;
    await assert.rejects(c.refresh({ auto: true }), /backoff/);
    assert.equal(f.launched.length, 1, 'no service session while it waits');
    // After the first wait it tries again; a second failure waits twice as long.
    now += 15 * 60_000;
    await assert.rejects(c.refresh({ auto: true }), /bad-answer/);
    assert.equal(f.launched.length, 2);
    now += 20 * 60_000;
    await assert.rejects(c.refresh({ auto: true }), /backoff/, 'twice as long the second time');
    assert.equal(f.launched.length, 2);
    // By hand it always asks, wait or not.
    await assert.rejects(c.refresh(), /bad-answer/);
    assert.equal(f.launched.length, 3);
    ok = true;
    await c.refresh();
    assert.equal(f.launched.length, 4);
    // A success clears the wait: the next automatic one goes at once.
    await c.refresh({ auto: true });
    assert.equal(f.launched.length, 5);
    assert.equal('error' in c.view(), false, 'nothing of it kept in the list');
  } finally { await t.cleanup(); }
});

test('the wait never grows past a day', async () => {
  const t = await tempDir();
  try {
    const f = fakeEngine(() => 'not json');
    let now = 1_000_000;
    const c = new CloudRoutines({ engine: f.engine, home: t.dir, env: {}, newId: () => 'id', publish: () => {}, now: () => now });
    await c.load();
    for (let i = 0; i < 12; i++) await assert.rejects(c.refresh(), /bad-answer/);
    now += 24 * 3_600_000 - 1;
    await assert.rejects(c.refresh({ auto: true }), /backoff/);
    now += 1;
    await assert.rejects(c.refresh({ auto: true }), /bad-answer/);
  } finally { await t.cleanup(); }
});
