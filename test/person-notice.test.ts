import { test } from 'node:test';
import assert from 'node:assert/strict';
import { personNotice } from '../src/wiring/person-notice.ts';

/**
 * Where a notice for the person goes (spec 6): with a tab listening, the page shows it (it keeps
 * quiet for what is in front); with none, the operating system, only if the person turned
 * notifications on, and with an engine only where it allows native ones (a test's never does).
 */

function setup(o: { subscribers: number; notifications?: string; engine?: boolean; native?: boolean }) {
  const published: unknown[] = []; const native: string[] = [];
  const notice = personNotice({
    hub: { subscribers: o.subscribers, publish: (type: string, data: unknown) => { published.push([type, data]); } },
    settings: { notifications: o.notifications ?? 'on' },
    opts: { ...(o.engine ? { engine: {} } : {}), ...(o.native ? { nativeNotifications: true } : {}) },
    notifyPerson: (title, body) => native.push(`${title}: ${body}`),
  });
  return { notice, published, native };
}
const n = { sessionId: '', askId: 'routine-a', title: 'Informe', body: 'Ha fallado' };

test('a tab listening: the page shows it, the system does not', () => {
  const s = setup({ subscribers: 1 });
  s.notice(n);
  assert.deepEqual([s.published, s.native], [[['notify', n]], []]);
});

test('no tab: the system shows it when notifications are on; off, nothing', () => {
  const on = setup({ subscribers: 0 });
  on.notice(n);
  assert.deepEqual([on.published, on.native], [[], ['Informe: Ha fallado']]);
  const off = setup({ subscribers: 0, notifications: 'off' });
  off.notice(n);
  assert.deepEqual([off.published, off.native], [[], []]);
});

test('with an engine, native notices only where it allows them', () => {
  const quiet = setup({ subscribers: 0, engine: true });
  quiet.notice(n);
  assert.deepEqual(quiet.native, []);
  const allowed = setup({ subscribers: 0, engine: true, native: true });
  allowed.notice(n);
  assert.deepEqual(allowed.native, ['Informe: Ha fallado']);
});
