import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Usage } from '../src/core/usage.ts';
import { tempDir } from './helpers.ts';

const at = (s: string) => new Date(s).getTime();

test('Uso: sums by day, project and session for today, week and month; limits kept and expired', async () => {
  const t = await tempDir();
  let now = at('2026-11-01T12:00:00');
  try {
    const u = new Usage(t.dir, () => now);
    await u.load();
    const usage = { inputTokens: 100, outputTokens: 50, cacheReadTokens: 800, cacheCreationTokens: 50 };
    await u.turn({ at: at('2026-11-01T10:00:00'), sessionId: 'a', projectPath: '/w/tienda', model: 'haiku', costUsd: 0.01, usage });
    await u.turn({ at: at('2026-11-01T11:00:00'), sessionId: 'b', projectPath: '/w/blog', model: 'opus', costUsd: 0.5, usage });
    await u.turn({ at: at('2026-10-29T11:00:00'), sessionId: 'a', projectPath: '/w/tienda', model: 'haiku', costUsd: 0.02, usage: null });
    await u.turn({ at: at('2026-09-01T11:00:00'), sessionId: 'c', projectPath: '/w/old', model: 'haiku', costUsd: 9, usage });
    const again = new Usage(t.dir, () => now);
    await again.load();
    const today = again.view('today', { tokens: 0, sessions: 0 });
    assert.equal(today.totals.turns, 2);
    assert.equal(today.totals.tokens, 2000);
    assert.deepEqual(today.byProject.map((r) => r.key), ['/w/blog', '/w/tienda'], 'biggest cost first');
    const week = again.view('week', { tokens: 5, sessions: 1 });
    assert.equal(week.series.length, 7, 'every day of the week, turns or not');
    assert.equal(week.series.filter((p) => p.turns === 0).length, 5, 'the empty days are still columns');
    assert.ok(Math.abs(week.totals.costUsd - 0.53) < 1e-9);
    assert.equal(again.view('month', { tokens: 0, sessions: 0 }).totals.turns, 3, 'September is out of the last 30 days');
    // One project: its turns alone, by day and session.
    const tienda = again.view('week', { tokens: 0, sessions: 0 }, [], { project: '/w/tienda' });
    assert.equal(tienda.totals.turns, 2, 'only the tienda turns of the week');
    assert.deepEqual(tienda.byProject.map((r) => r.key), ['/w/tienda']);
    assert.deepEqual(tienda.bySession.map((r) => r.key), ['a']);
    assert.equal(again.view('week', { tokens: 0, sessions: 0 }, [], { project: '/w/blog' }).totals.turns, 1);
    await again.limit({ status: 'rejected', resetsAt: at('2026-11-01T15:40:00') / 1000, limitType: 'five_hour' });
    assert.equal(again.currentLimits()[0]!.status, 'rejected');
    assert.equal(again.currentLimits()[0]!.resetsAt, at('2026-11-01T15:40:00'));
    now = at('2026-11-01T16:00:00');
    assert.equal(again.currentLimits()[0]!.status, 'allowed', 'past its reset time');
    assert.equal(again.limitedUntil(), null);
    // A limit with no reset time holds an hour from its notice, then ends by itself.
    await again.limit({ status: 'rejected', limitType: 'seven_day' });
    assert.ok(again.limitedUntil()! > now);
    now += 3_600_001;
    assert.equal(again.limitedUntil(), null);
  } finally { await t.cleanup(); }
});

test('Uso keeps each turn’s four counts: the session series and the day split', async () => {
  const t = await tempDir();
  const now = at('2026-11-12T12:00:00');
  try {
    // A line from before the change: it has the sum, not the four counts.
    await writeFile(join(t.dir, 'usage.jsonl'), JSON.stringify({ at: at('2026-11-12T09:00:00'), sessionId: 's', projectPath: '/w/x', model: 'haiku', costUsd: 0.01, tokens: 1000 }) + '\n');
    const u = new Usage(t.dir, () => now);
    await u.load();
    const a = { inputTokens: 100, outputTokens: 50, cacheReadTokens: 800, cacheCreationTokens: 50, reasoningTokens: 40 };
    const b = { inputTokens: 200, outputTokens: 60, cacheReadTokens: 900, cacheCreationTokens: 40 };
    await u.turn({ at: at('2026-11-12T10:00:00'), sessionId: 's', projectPath: '/w/x', model: 'haiku', costUsd: 0.01, usage: a });
    await u.turn({ at: at('2026-11-12T11:00:00'), sessionId: 'other', projectPath: '/w/x', model: 'haiku', costUsd: 0.01, usage: b });
    await u.turn({ at: at('2026-11-12T11:30:00'), sessionId: 's', projectPath: '/w/x', model: 'haiku', costUsd: 0.02, usage: b });
    const again = new Usage(t.dir, () => now);
    await again.load();
    assert.deepEqual(again.series('s', 30), [
      { at: at('2026-11-12T09:00:00'), tokens: 1000, costUsd: 0.01, turns: 1, usage: null, unknown: 1000, turn: 1 },
      { at: at('2026-11-12T10:00:00'), tokens: 1000, costUsd: 0.01, turns: 1, usage: a, unknown: 0, turn: 2 },
      { at: at('2026-11-12T11:30:00'), tokens: 1200, costUsd: 0.02, turns: 1, usage: b, unknown: 0, turn: 3 },
    ], 'the session’s turns, oldest first; the old one without detail');
    assert.deepEqual(again.series('s', 0), [], 'no limit, no columns');
    assert.deepEqual(again.series('s', 2).map((x) => x.at), [at('2026-11-12T10:00:00'), at('2026-11-12T11:30:00')], 'the last two');
    assert.equal('reasoningTokens' in (again.series('s', 30)[2]!.usage ?? {}), false, 'a turn without the field leaves no zero');
    assert.deepEqual(again.series('other', 30).map((x) => x.tokens), [1200]);
    const day = again.view('today', { tokens: 0, sessions: 0 }).series;
    assert.equal(day.length, 1);
    assert.equal(day[0]!.tokens, 4400, 'the old line still counts in the day');
    assert.equal(day[0]!.costUsd, 0.05, 'the day’s cost, for the tooltip');
    assert.equal(day[0]!.turns, 4);
    assert.deepEqual(day[0]!.usage, { inputTokens: 500, outputTokens: 170, cacheReadTokens: 2600, cacheCreationTokens: 130, reasoningTokens: 40 }, 'the known parts, reasoning inside the output');
    assert.equal(day[0]!.unknown, 1000, 'the old line, unsplit');
  } finally { await t.cleanup(); }
});

// Plan limits: what holds, what lifts an old rejection, and limits.json edited on disk.
const OFF = { overageStatus: 'rejected' as const, overageDisabledReason: 'org_level_disabled', overageInUse: false };

async function fresh(now: () => number): Promise<{ u: Usage; dir: string; cleanup: () => Promise<void> }> {
  const t = await tempDir();
  const u = new Usage(t.dir, now);
  await u.load();
  return { u, dir: t.dir, cleanup: t.cleanup };
}

test('a rejected *_overage_included holds unless extra usage is in use; a rejected overage holds', async () => {
  const now = at('2026-11-15T12:00:00');
  const s = await fresh(() => now);
  try {
    const resetsAt = at('2026-11-19T10:00:00') / 1000;
    await s.u.limit({ status: 'rejected', resetsAt, limitType: 'seven_day_overage_included', ...OFF });
    assert.equal(s.u.limitedUntil(), resetsAt * 1000, 'without extra usage: a real weekly limit');
    await s.u.limit({ status: 'rejected', resetsAt, limitType: 'seven_day_overage_included' });
    assert.equal(s.u.limitedUntil(), resetsAt * 1000, 'without the field: it holds');
    await s.u.limit({ status: 'rejected', resetsAt, limitType: 'seven_day_overage_included', overageInUse: true });
    assert.equal(s.u.limitedUntil(), null, 'the request goes on extra usage: nothing held');
    await s.u.limit({ status: 'rejected', resetsAt, limitType: 'overage' });
    assert.equal(s.u.limitedUntil(), resetsAt * 1000, 'no extra credits left: it holds');
    await s.u.limit({ status: 'rejected', resetsAt, limitType: 'something_new' });
    await s.u.limit({ status: 'allowed', limitType: 'overage' });
    assert.equal(s.u.limitedUntil(), null, 'a type it does not know is shown, not held');
  } finally { await s.cleanup(); }
});

test('the incident: an old *_overage_included rejection is lifted by a later seven_day allowed', async () => {
  let now = at('2026-11-14T12:00:00');
  const s = await fresh(() => now);
  try {
    await s.u.limit({ status: 'rejected', resetsAt: at('2026-11-19T10:00:00') / 1000, limitType: 'seven_day_overage_included', ...OFF });
    assert.ok(s.u.limitedUntil());
    now = at('2026-11-15T09:00:00');
    await s.u.limit({ status: 'allowed', resetsAt: at('2026-11-20T10:00:00') / 1000, limitType: 'seven_day', utilization: 0.4, ...OFF });
    assert.equal(s.u.limitedUntil(), null);
    const again = new Usage(s.dir, () => now);
    await again.load();
    assert.equal(again.limitedUntil(), null, 'lifted on disk too');
  } finally { await s.cleanup(); }
});

test('an allowed notice lifts its own type (and overage, unknown), never another main limit', async () => {
  let now = at('2026-11-15T12:00:00');
  const s = await fresh(() => now);
  try {
    const resetsAt = at('2026-11-15T15:00:00') / 1000;
    await s.u.limit({ status: 'rejected', resetsAt, limitType: 'five_hour' });
    await s.u.limit({ status: 'rejected', resetsAt, limitType: 'unknown' });
    now += 60_000;
    await s.u.limit({ status: 'allowed', limitType: 'seven_day', utilization: 0.3 });
    assert.equal(s.u.currentLimits().find((l) => l.type === 'five_hour')!.status, 'rejected', 'seven_day says nothing of five_hour');
    assert.equal(s.u.currentLimits().find((l) => l.type === 'unknown')!.status, 'allowed', 'a notice without type is lifted');
    now += 60_000;
    await s.u.limit({ status: 'allowed_warning', limitType: 'five_hour', utilization: 0.95 });
    assert.equal(s.u.limitedUntil(), null);
  } finally { await s.cleanup(); }
});

test('an allowed notice equal to the stored one still lifts; one on extra usage lifts nothing', async () => {
  let now = at('2026-11-15T12:00:00');
  const s = await fresh(() => now);
  try {
    await s.u.limit({ status: 'allowed', limitType: 'seven_day', utilization: 0.4 });
    await s.u.limit({ status: 'rejected', resetsAt: at('2026-11-19T10:00:00') / 1000, limitType: 'seven_day_overage_included' });
    now += 60_000;
    await s.u.limit({ status: 'allowed', limitType: 'seven_day', utilization: 0.4, overageInUse: true });
    assert.ok(s.u.limitedUntil(), 'passing on extra usage proves nothing about the plan');
    now += 60_000;
    const v = await s.u.limit({ status: 'allowed', limitType: 'seven_day', utilization: 0.4 });
    assert.ok(v, 'same notice as stored, but it lifted something');
    assert.equal(s.u.limitedUntil(), null);
  } finally { await s.cleanup(); }
});

test('an allowed notice on extra usage keeps a rejection of its own type; a rejection holds before it is written', async () => {
  let now = at('2026-11-15T12:00:00');
  const s = await fresh(() => now);
  try {
    const resetsAt = at('2026-11-19T10:00:00') / 1000;
    const pending = s.u.limit({ status: 'rejected', resetsAt, limitType: 'seven_day' });
    assert.equal(s.u.limitedUntil(), resetsAt * 1000, 'held at once, before the write');
    await pending;
    now += 60_000;
    assert.equal(await s.u.limit({ status: 'allowed', limitType: 'seven_day', utilization: 1, overageInUse: true }), null);
    assert.equal(s.u.limitedUntil(), resetsAt * 1000, 'the request passed on extra usage: the plan’s limit still holds');
  } finally { await s.cleanup(); }
});

test('an older allowed notice waiting its turn does not overwrite a newer rejection; a repeated rejection rewrites an edited file', async () => {
  let now = at('2026-11-15T12:00:00');
  const s = await fresh(() => now);
  try {
    const resetsAt = at('2026-11-19T10:00:00') / 1000;
    const a = s.u.limit({ status: 'allowed', limitType: 'seven_day', utilization: 0.9 });
    now += 1;
    const r = s.u.limit({ status: 'rejected', resetsAt, limitType: 'seven_day' });
    await Promise.all([a, r]);
    assert.equal(s.u.limitedUntil(), resetsAt * 1000, 'the rejection stands');
    // Edited by hand to drop it; the same rejection comes again: it is written back, not only kept in memory.
    await writeFile(join(s.dir, 'limits.json'), JSON.stringify({ version: 1, limits: [] }) + '\n');
    now += 60_000;
    await s.u.limit({ status: 'rejected', resetsAt, limitType: 'seven_day' });
    const again = new Usage(s.dir, () => now);
    await again.load();
    assert.equal(again.limitedUntil(), resetsAt * 1000, 'on disk too, so a restart keeps it');
  } finally { await s.cleanup(); }
});

test('two equal rejections at once: one is written and shown, and a restart keeps it', async () => {
  const now = at('2026-11-15T12:00:00');
  const s = await fresh(() => now);
  try {
    const n = { status: 'rejected' as const, resetsAt: at('2026-11-19T10:00:00') / 1000, limitType: 'five_hour' };
    const views = await Promise.all([s.u.limit(n), s.u.limit(n)]);
    assert.equal(views.filter((v) => v !== null).length, 1, 'shown once');
    const again = new Usage(s.dir, () => now);
    await again.load();
    assert.equal(again.limitedUntil(), at('2026-11-19T10:00:00'));
  } finally { await s.cleanup(); }
});

test('extra usage is on only when the last notice about it said so', async () => {
  let now = at('2026-11-15T12:00:00');
  const s = await fresh(() => now);
  try {
    assert.equal(s.u.overageEnabled(), false, 'nothing known: no charge line');
    await s.u.limit({ status: 'allowed', limitType: 'five_hour', overageStatus: 'allowed' });
    assert.equal(s.u.overageEnabled(), true);
    now += 60_000;
    await s.u.limit({ status: 'allowed', limitType: 'seven_day', ...OFF });
    assert.equal(s.u.overageEnabled(), false);
  } finally { await s.cleanup(); }
});

test('a good turn lifts older rejections only with proof it did not run on extra usage', async () => {
  let now = at('2026-11-15T12:00:00');
  const s = await fresh(() => now);
  try {
    const resetsAt = at('2026-11-19T10:00:00') / 1000;
    await s.u.limit({ status: 'rejected', resetsAt, limitType: 'seven_day' });
    now += 60_000;
    assert.equal(await s.u.turnOk({ since: now - 1000, model: 'claude-sonnet-4-5' }), false, 'no notice in the turn, extra usage maybe on');
    assert.ok(s.u.limitedUntil());
    assert.equal(await s.u.turnOk({ since: now - 1000, model: 'claude-sonnet-4-5', overageInUse: true }), false, 'the turn ran on extra usage');
    assert.ok(s.u.limitedUntil());
    assert.equal(await s.u.turnOk({ since: now - 1000, model: 'claude-sonnet-4-5', overageInUse: false }), true, 'the turn said: no extra usage');
    assert.equal(s.u.limitedUntil(), null);
    // Extra usage disabled in what is stored: proof enough.
    await s.u.limit({ status: 'rejected', resetsAt, limitType: 'five_hour', ...OFF });
    now += 60_000;
    assert.equal(await s.u.turnOk({ since: now - 1000, model: 'claude-sonnet-4-5' }), true);
    assert.equal(s.u.limitedUntil(), null);
    // A rejection that came during the turn stays.
    const since = now;
    now += 60_000;
    await s.u.limit({ status: 'rejected', resetsAt, limitType: 'five_hour', ...OFF });
    now += 60_000;
    assert.equal(await s.u.turnOk({ since, model: 'claude-sonnet-4-5' }), false);
    assert.ok(s.u.limitedUntil());
  } finally { await s.cleanup(); }
});

test('a good turn lifts seven_day_opus only for Opus and seven_day_sonnet only for Sonnet', async () => {
  let now = at('2026-11-15T12:00:00');
  const s = await fresh(() => now);
  try {
    const resetsAt = at('2026-11-19T10:00:00') / 1000;
    await s.u.limit({ status: 'rejected', resetsAt, limitType: 'seven_day_opus', ...OFF });
    await s.u.limit({ status: 'rejected', resetsAt, limitType: 'seven_day_sonnet', ...OFF });
    now += 60_000;
    await s.u.turnOk({ since: now - 1000, model: 'claude-sonnet-4-5', overageInUse: false });
    const st = (type: string) => s.u.currentLimits().find((l) => l.type === type)!.status;
    assert.equal(st('seven_day_opus'), 'rejected', 'Sonnet says nothing of Opus');
    assert.equal(st('seven_day_sonnet'), 'allowed');
    await s.u.limit({ status: 'rejected', resetsAt, limitType: 'seven_day_sonnet', ...OFF });
    now += 60_000;
    await s.u.turnOk({ since: now - 1000, model: 'default', overageInUse: false });
    assert.equal(st('seven_day_opus'), 'rejected', 'an alias it does not know lifts neither');
    assert.equal(st('seven_day_sonnet'), 'rejected');
    await s.u.turnOk({ since: now - 1000, model: 'claude-opus-4-1', overageInUse: false });
    assert.equal(st('seven_day_opus'), 'allowed');
    assert.equal(st('seven_day_sonnet'), 'rejected');
  } finally { await s.cleanup(); }
});

test('an old limits.json without the new fields holds as before; a fresh rejection re-arms with its date', async () => {
  let now = at('2026-11-15T12:00:00');
  const t = await tempDir();
  try {
    await writeFile(join(t.dir, 'limits.json'), JSON.stringify({ version: 1, limits: [{ type: 'seven_day', status: 'rejected', resetsAt: at('2026-11-19T10:00:00'), utilization: null, at: at('2026-11-12T10:00:00') }] }));
    const u = new Usage(t.dir, () => now);
    await u.load();
    assert.equal(u.limitedUntil(), at('2026-11-19T10:00:00'));
    now += 60_000;
    await u.limit({ status: 'rejected', resetsAt: at('2026-11-16T08:00:00') / 1000, limitType: 'seven_day' });
    assert.equal(u.limitedUntil(), at('2026-11-16T08:00:00'), 'the fresh date, not the old one');
  } finally { await t.cleanup(); }
});

test('limits.json edited on disk applies at the next check; an own notice does not overwrite it; a broken file frees nothing', async () => {
  let now = at('2026-11-15T12:00:00');
  const s = await fresh(() => now);
  const file = join(s.dir, 'limits.json');
  try {
    await s.u.limit({ status: 'rejected', resetsAt: at('2026-11-19T10:00:00') / 1000, limitType: 'seven_day_overage_included' });
    assert.equal(await s.u.reload(), false, 'its own write is no change');
    // Edited by hand (or another instance): the rejection is gone.
    await writeFile(file, JSON.stringify({ version: 1, limits: [{ type: 'seven_day', status: 'allowed', resetsAt: null, utilization: 0.4, at: now }] }) + '\n');
    assert.equal(await s.u.reload(), true);
    assert.equal(s.u.limitedUntil(), null);
    // Edited again, then a notice of its own before the check: the edit is read first, not overwritten.
    await writeFile(file, JSON.stringify({ version: 1, limits: [] }) + '   \n');
    now += 60_000;
    await s.u.limit({ status: 'allowed', limitType: 'five_hour', utilization: 0.1 });
    assert.deepEqual(s.u.currentLimits().map((l) => l.type), ['five_hour'], 'the edit was read before writing');
    assert.equal(await s.u.reload(), true, 'the edit read by the notice is still reported to the page');
    assert.equal(await s.u.reload(), false);
    // A broken file keeps what is known.
    await s.u.limit({ status: 'rejected', resetsAt: at('2026-11-19T10:00:00') / 1000, limitType: 'seven_day' });
    await writeFile(file, '{"version":1,"limi');
    assert.equal(await s.u.reload(), false);
    assert.ok(s.u.limitedUntil(), 'still held');
  } finally { await s.cleanup(); }
});

test('turns per session: counted on load and on each new turn, without walking the whole register', async () => {
  const t = await tempDir();
  const now = at('2026-11-01T12:00:00');
  try {
    const u = new Usage(t.dir, () => now);
    await u.load();
    assert.equal(u.count('a'), 0);
    await u.turn({ at: now - 1000, sessionId: 'a', projectPath: '/w', model: null, costUsd: null, usage: null });
    await u.turn({ at: now - 900, sessionId: 'b', projectPath: '/w', model: null, costUsd: null, usage: null });
    await u.turn({ at: now - 800, sessionId: 'a', projectPath: '/w', model: null, costUsd: null, usage: null });
    assert.deepEqual([u.count('a'), u.count('b'), u.count('c')], [2, 1, 0]);
    const again = new Usage(t.dir, () => now);
    await again.load();
    assert.deepEqual([again.count('a'), again.count('b')], [2, 1], 'read back from usage.jsonl');
    await again.turn({ at: now, sessionId: 'b', projectPath: '/w', model: null, costUsd: null, usage: null });
    assert.equal(again.count('b'), 2);
    // A second load starts again from the file, it does not add on top of what was counted.
    await again.load();
    assert.deepEqual([again.count('a'), again.count('b')], [2, 2]);
  } finally { await t.cleanup(); }
});

test('a project erased: its turns keep their cost but not its folder, in memory and on disk', async () => {
  const t = await tempDir();
  try {
    const now = Date.UTC(2026, 11, 15, 12);
    const u = new Usage(t.dir, () => now);
    await u.load();
    await u.turn({ at: now, sessionId: 's1', projectPath: '/w/Casos/caso-abc', model: 'opus', costUsd: 0.5, usage: null });
    await u.turn({ at: now, sessionId: 's2', projectPath: '/w/otro', model: 'opus', costUsd: 0.25, usage: null });
    await u.forgetProject('/w/Casos/caso-abc');
    const { readFile } = await import('node:fs/promises');
    const text = await readFile(join(t.dir, 'usage.jsonl'), 'utf8');
    assert.equal(text.includes('caso-abc'), false);
    assert.equal(text.includes('/w/otro'), true);
    const again = new Usage(t.dir, () => now);
    await again.load();
    assert.equal(again.count('s1'), 1, 'the turn and its cost stay');
    // Turns of other sessions written while a project is forgotten: none is lost.
    const turns = Array.from({ length: 40 }, (_, k) => u.turn({ at: now, sessionId: `o${k}`, projectPath: '/w/otro', model: 'opus', costUsd: 0.01, usage: null }));
    await Promise.all([u.forgetProject('/w/otro'), ...turns, u.forgetProject('/w/nada')]);
    const after = (await readFile(join(t.dir, 'usage.jsonl'), 'utf8')).trim().split('\n');
    assert.equal(after.filter((l) => /"sessionId":"o\d+"/.test(l)).length, 40);
  } finally { await t.cleanup(); }
});
