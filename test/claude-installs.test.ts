import { test } from 'node:test';
import assert from 'node:assert/strict';
import { otherInstalls, otherInstallsLine } from '../src/shared/claude-installs.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { doctorReport } from '../src/system/doctor.ts';

/**
 * Claude Code installed more than once: Estado, the guide and `battuta doctor` say which others
 * there are besides the one Battuta uses, each with its version or «no responde».
 */
const t = makeT('es');

test('the others are every install but the one in use; with the SDK\'s copy in use, all of them', () => {
  const installs = [{ path: '/a/claude', version: '2.1.300' }, { path: '/b/claude', version: '2.1.330' }];
  assert.deepEqual(otherInstalls({ path: '/b/claude', installs }), [{ path: '/a/claude', version: '2.1.300' }]);
  assert.deepEqual(otherInstalls({ path: '/sdk/claude', installs: [{ path: '/a/claude', version: '2.1.300' }] }), [{ path: '/a/claude', version: '2.1.300' }]);
  assert.deepEqual(otherInstalls({ path: '/b/claude', installs: [{ path: '/b/claude', version: '2.1.330' }] }), []);
  assert.deepEqual(otherInstalls({ path: null }), []);
});

test('said in one line: which ones, with their versions or that they do not answer', () => {
  const line = otherInstallsLine([{ path: '/a/claude', version: '2.1.300' }, { path: '/c/claude', version: null }], t);
  assert.match(line!, /\/a\/claude \(2\.1\.300\)/);
  assert.match(line!, /\/c\/claude \(no responde\)/);
  assert.match(line!, /más nueva/);
  assert.equal(otherInstallsLine([], t), null);
});

test('battuta doctor says them under Claude Code', () => {
  const checks = [{ id: 'claude' as const, ok: true, required: true, version: '2.1.330', detail: '/b/claude', others: [{ path: '/a/claude', version: '2.1.300' }] }];
  const { lines } = doctorReport(checks, null, t);
  assert.ok(lines.some((l) => /\/a\/claude \(2\.1\.300\)/.test(l)), lines.join('\n'));
  // None works: no «Battuta usa la más nueva».
  const broken = doctorReport([{ ...checks[0]!, ok: false, version: null }], null, t);
  assert.ok(!broken.lines.some((l) => /más nueva/.test(l)), broken.lines.join('\n'));
});
