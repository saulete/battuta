import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReleaseUpdate, type ReleaseUpdateDeps } from '../src/core/release-update.ts';
import type { ReleaseUpdateView, SelfUpdateWait } from '../src/shared/api.ts';
import type { ReleaseResult } from '../src/system/release-switch.ts';

const WORK: SelfUpdateWait[] = [{ kind: 'working', id: 's1', name: 'Arreglar el login', n: 1 }];

function make(o: Partial<ReleaseUpdateDeps> & { busy?: () => SelfUpdateWait[] } = {}) {
  const calls = { install: 0, handOver: [] as { from: string; to: string }[] };
  const published: ReleaseUpdateView[] = [];
  let result: ReleaseResult | null = null;
  const u = new ReleaseUpdate({
    enabled: true, running: '0.3.1',
    raw: (v) => (v === '0.3.2' ? { bytes: Buffer.from('m'), sig: Buffer.from('s') } : null),
    install: async () => { calls.install++; return { version: '0.3.2', path: '/v/0.3.2' }; },
    waitingFor: o.busy ?? (() => []),
    handOver: async (p) => { calls.handOver.push(p); return { ok: true, detail: '' }; },
    readResult: async () => result,
    writeResult: async (r) => { result = r; },
    publish: (v) => published.push(v),
    pollMs: 10,
    ...o,
  });
  return { u, calls, published, setResult: (r: ReleaseResult | null) => { result = r; } };
}

const settle = () => new Promise((r) => setTimeout(r, 30));

test('«Actualizar» with Battuta free: takes the version, then hands over at once', async () => {
  const m = make();
  assert.equal(await m.u.apply('0.3.2'), 'ok');
  await settle();
  assert.equal(m.calls.install, 1);
  assert.deepEqual(m.calls.handOver, [{ from: '0.3.1', to: '0.3.2' }]);
  assert.equal(m.u.view().phase, 'restarting');
  assert.ok(m.published.some((v) => v.phase === 'downloading'));
});

test('refused when off, when another one is under way, or when the version is not the one found', async () => {
  assert.equal(await make({ enabled: false }).u.apply('0.3.2'), 'disabled');
  assert.equal(await make().u.apply('0.9.9'), 'changed');
  const m = make({ install: () => new Promise(() => {}) });
  assert.equal(await m.u.apply('0.3.2'), 'ok');
  assert.equal(await m.u.apply('0.3.2'), 'in-progress');
});

test('a version that cannot be taken: said, nothing handed over, back to idle', async () => {
  const m = make({ install: async () => { throw new Error('release: what unpacked is not the tree the manifest signed'); } });
  await m.u.apply('0.3.2');
  await settle();
  assert.equal(m.u.view().phase, 'idle');
  assert.equal(m.u.view().error, 'damaged');
  assert.deepEqual(m.calls.handOver, []);
});

test('with work under way it waits; «Reiniciar ya» hands over; «Cancelar» stops waiting', async () => {
  const m = make({ busy: () => WORK });
  await m.u.apply('0.3.2');
  await settle();
  assert.equal(m.u.view().phase, 'waiting');
  assert.deepEqual(m.u.view().waitingFor, WORK);
  assert.equal(m.u.cancel(), true);
  assert.equal(m.u.view().phase, 'idle');
  await m.u.apply('0.3.2');
  await settle();
  assert.equal(await m.u.restartNow(), true);
  assert.deepEqual(m.calls.handOver, [{ from: '0.3.1', to: '0.3.2' }]);
});

test('waiting: once Battuta is free for a few looks in a row, it hands over by itself', async () => {
  let work = WORK;
  const m = make({ busy: () => work });
  await m.u.apply('0.3.2');
  await settle();
  assert.equal(m.u.view().phase, 'waiting');
  work = [];
  await new Promise((r) => setTimeout(r, 120));
  assert.deepEqual(m.calls.handOver, [{ from: '0.3.1', to: '0.3.2' }]);
});

test('a helper that cannot start: said, back to idle', async () => {
  const m = make({ handOver: async () => ({ ok: false, detail: 'helper-missing' }) });
  await m.u.apply('0.3.2');
  await settle();
  assert.equal(m.u.view().phase, 'idle');
  assert.equal(m.u.view().error, 'helper');
});

test('the last result is read after a start, and «Entendido» marks it seen', async () => {
  const m = make();
  m.setResult({ ok: false, from: '0.3.1', to: '0.3.2', at: 1, seen: false, reason: 'no-answer' });
  await m.u.refreshLast();
  assert.equal(m.u.view().last?.to, '0.3.2');
  await m.u.seen();
  assert.equal(m.u.view().last?.seen, true);
});

test('why it did not go, in the page\'s words: a package from npm that is not the signed one is «damaged», offline is «network»', async () => {
  const { errorKind } = await import('../src/core/release-update.ts');
  assert.equal(errorKind('sha512: the package from npm is not the one the manifest signed'), 'damaged');
  assert.equal(errorKind('release: the package holds @anthropic-ai/claude-agent-sdk, which it must leave out'), 'damaged');
  assert.equal(errorKind('release: what npm gave is not @anthropic-ai/claude-agent-sdk 0.3.322'), 'damaged');
  assert.equal(errorKind('fetch failed'), 'network');
  assert.equal(errorKind('redirect'), 'network');
});
