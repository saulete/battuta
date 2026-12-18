import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ASSISTANT_PRICING, KNOWN_ASSISTANTS, tokensUnreported, zeroIsUnknown } from '../src/shared/assistants.ts';

/**
 * A turn's 0: a price, or a model without one. The assistant's own provider is a fact of the
 * assistants' table, never a name written where the turn is counted.
 */
test('every known assistant says where its cost comes from', () => {
  for (const a of KNOWN_ASSISTANTS) assert.ok(ASSISTANT_PRICING[a], a);
  assert.deepEqual(ASSISTANT_PRICING.opencode, { ownProvider: 'opencode', zeroMayBeUnknown: true, tokensAlways: false });
  assert.equal(ASSISTANT_PRICING['claude-code'].zeroMayBeUnknown, false);
});

test('a 0 is «no price known» only for an estimate, with tokens, off the own and the local providers', () => {
  const base = { assistant: 'opencode', provider: 'openrouter', tokens: 15, local: false };
  assert.equal(zeroIsUnknown(base), true);
  assert.equal(zeroIsUnknown({ ...base, tokens: null }), true, 'tokens not reported: it may have used some');
  assert.equal(zeroIsUnknown({ ...base, tokens: 0 }), false, 'nothing used costs nothing');
  assert.equal(zeroIsUnknown({ ...base, provider: 'opencode' }), false, 'its own free models');
  assert.equal(zeroIsUnknown({ ...base, local: true }), false, 'a provider on this machine');
  assert.equal(zeroIsUnknown({ ...base, assistant: 'claude-code' }), false, 'Claude Code\'s 0 is a price');
  assert.equal(zeroIsUnknown({ ...base, assistant: 'another' }), false, 'an assistant this Battuta does not know estimates nothing');
});

test('tokens «not reported»: only an assistant that may not report them, on a turn that did not fail', () => {
  const base = { assistant: 'opencode', tokens: 0 };
  assert.equal(tokensUnreported(base), true);
  assert.equal(tokensUnreported({ ...base, ok: false }), false, 'a failed turn may have used nothing');
  assert.equal(tokensUnreported({ ...base, usage: { inputTokens: 0 } }), false, 'counts that are zero are zero');
  assert.equal(tokensUnreported({ ...base, tokens: 10 }), false, 'a total without the split is known');
  assert.equal(tokensUnreported({ ...base, assistant: 'claude-code' }), false, 'Claude Code always reports them');
});
