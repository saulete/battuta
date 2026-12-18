import { test } from 'node:test';
import assert from 'node:assert/strict';
import { repeatedFailure } from '../src/core/flows/index.ts';

/** The fix the runs already show: the same step failing the same way in two or more of them. */
test('the same step and error in two runs is said, with the newest run; once, or different errors, is not', () => {
  const f = (step: string, error: string) => ({ step, label: `Paso ${step}`, error });
  assert.equal(repeatedFailure([]), null);
  assert.equal(repeatedFailure([{ run: 'a', at: 1, failures: [f('comparar', 'x'), f('comparar', 'x')] }]), null, 'two cases of one run are not two runs');
  assert.equal(repeatedFailure([{ run: 'a', at: 1, failures: [f('comparar', 'x')] }, { run: 'b', at: 2, failures: [f('comparar', 'y')] }]), null, 'another error');
  assert.equal(repeatedFailure([{ run: 'a', at: 1, failures: [f('leer', 'x')] }, { run: 'b', at: 2, failures: [f('comparar', 'x')] }]), null, 'another step');
  assert.deepEqual(
    repeatedFailure([{ run: 'a', at: 1, failures: [f('comparar', 'x ')] }, { run: 'b', at: 3, failures: [f('comparar', 'x')] }, { run: 'c', at: 2, failures: [f('leer', 'z')] }]),
    { step: 'comparar', label: 'Paso comparar', error: 'x', runs: 2, run: 'b' },
  );
  // One case taken again run after run belongs to the newest run, which says in how many it failed.
  assert.deepEqual(repeatedFailure([{ run: 'b', at: 2, failures: [{ ...f('comparar', 'x'), failedRuns: 3 }] }]), { step: 'comparar', label: 'Paso comparar', error: 'x', runs: 3, run: 'b' });
  // The one in more runs wins over a newer one in fewer.
  const runs = [
    { run: 'a', at: 1, failures: [f('leer', 'z')] }, { run: 'b', at: 2, failures: [f('leer', 'z')] }, { run: 'c', at: 3, failures: [f('leer', 'z'), f('comparar', 'x')] },
    { run: 'd', at: 4, failures: [f('comparar', 'x')] },
  ];
  assert.deepEqual(repeatedFailure(runs), { step: 'leer', label: 'Paso leer', error: 'z', runs: 3, run: 'c' });
});
