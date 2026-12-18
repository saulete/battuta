import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * The effort in the chat's combined model + effort menu, one piece for Claude Code and OpenCode:
 * below the search and outside the list; the model's own levels (OpenCode's engine's when a
 * session chose it), the level that applies marked (medium → high), a model known to take none
 * said, levels not confirmed said; ultracode only for Claude Code. The permissions menu keeps
 * only the modes.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'POST /api/sessions/s1/effort': undefined });
const { appState, t } = await import('../web/src/store.ts');
const { opencodeLevels, providerChoices, providerModels, choiceOf, effortToSend, effortShown, defaults } = await import('../web/src/models.ts');
const { catalog } = await import('../web/src/catalog.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Composer } = await import('../web/src/components/composer/Composer.tsx');
appState.value = stateOf({ lang: 'es', opencode: { on: true, freeModels: true } } as never);
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
opencodeLevels.value = { seen: true, models: { 'opencode/deep': ['low', 'high', 'max'], 'opencode/none': null } };

const draw = async (s: ReturnType<typeof summaryOf>) => {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Composer, { mode: 'session', session: s, splitNarrow: false }), box); });
  await act(async () => { await settle(); });
};
const open = async (cls: 'bt-model-btn' | 'bt-perm-btn') => {
  await act(async () => { box.querySelector<HTMLButtonElement>(`.${cls}`)!.click(); });
  await act(async () => { await settle(); });
};

test('the levels: OpenCode\'s engine\'s win; none known only once it gave levels; not seen, every level, not confirmed', () => {
  assert.deepEqual(choiceOf('opencode/deep', 'opencode')?.efforts, ['low', 'high', 'max']);
  assert.equal(choiceOf('opencode/deep', 'opencode')?.effortsKnown, true);
  assert.equal(choiceOf('opencode/none', 'opencode')?.noEffort, true);
  const unseen = choiceOf('opencode/other', 'opencode')!;
  assert.equal(unseen.effortsKnown, false);
  assert.equal(unseen.efforts.length, 5);
  const before = opencodeLevels.value;
  opencodeLevels.value = { seen: false, models: { 'opencode/none': null } };
  assert.equal(choiceOf('opencode/none', 'opencode')?.noEffort, undefined, 'never gave levels: not known that it takes none');
  opencodeLevels.value = before;
  assert.equal(choiceOf(null, 'opencode'), null, 'no model of its own: never Claude Code\'s default');
});

test('a provider that does not say its levels: every level, not confirmed; a model known to take none keeps none', () => {
  const before = providerModels.value;
  try {
    providerModels.value = { acme: { state: 'ok', models: [
      { id: 'unknown', name: 'unknown', efforts: [], effortsKnown: false },
      { id: 'none', name: 'none', efforts: [], effortsKnown: true },
    ] } };
    const [unknown, none] = providerChoices('acme');
    assert.deepEqual(unknown!.efforts, ['low', 'medium', 'high', 'xhigh', 'max']);
    assert.equal(unknown!.effortsKnown, false);
    assert.deepEqual(none!.efforts, []);
    assert.equal(none!.effortsKnown, true);
  } finally { providerModels.value = before; }
});

test('what is sent: OpenCode keeps the chosen level when its model takes any (its engine translates it); Claude Code only an exact one', () => {
  const deep = choiceOf('opencode/deep', 'opencode');
  assert.equal(effortToSend(deep, 'medium', 'opencode'), 'medium');
  assert.equal(effortShown(deep, 'medium', 'opencode'), 'high');
  assert.equal(effortToSend(choiceOf('opencode/none', 'opencode'), 'medium', 'opencode'), null);
  assert.equal(effortToSend(null, 'medium', 'opencode'), null, 'no model of its own: no effort, as nothing shows it');
  assert.equal(effortToSend(choiceOf('opencode/other', 'opencode'), 'medium', 'opencode'), 'medium', 'levels not known: as chosen');
  assert.equal(effortToSend({ ref: 'claude/x', label: '', provider: 'claude', efforts: ['low', 'high'], effortsKnown: true, auto: false, ultracode: false, isDefault: false }, 'medium'), null);
  // One rule for both assistants: levels not known keep the chosen level.
  assert.equal(effortToSend({ ref: 'p/x', label: '', provider: 'p', efforts: ['low', 'high'], effortsKnown: false, auto: false, ultracode: false, isDefault: false }, 'medium'), 'medium');
  assert.equal(effortToSend(null, 'medium'), 'medium', 'Claude Code\'s model not listed yet: as chosen');
});

test('an OpenCode session: the effort in the model\'s menu, the applied level marked and said, no ultracode; the permissions menu keeps only the modes', async () => {
  await draw(summaryOf({ id: 's1', assistant: 'opencode', modelRef: 'opencode/deep', provider: 'opencode', effort: 'medium', appliedEffort: 'high' }));
  assert.equal(box.querySelector('.bt-model-btn')!.getAttribute('aria-haspopup'), 'dialog', 'it opens a dialog, not a menu');
  await open('bt-model-btn');
  assert.equal(box.querySelector('.bt-model-popover')!.getAttribute('role'), 'dialog');
  const piece = box.querySelector('.bt-model-popover .bt-effort-section');
  assert.ok(piece, 'under the search, outside the list');
  assert.equal(box.querySelector('.model-list .bt-effort-section'), null);
  assert.ok(piece.compareDocumentPosition(box.querySelector('.model-list')!) & Node.DOCUMENT_POSITION_FOLLOWING, 'before the list');
  const radios = [...piece.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
  assert.deepEqual(radios.map((d) => d.getAttribute('aria-label')), ['low', 'high', 'max'].map((e) => tr(`effort.${e}` as never)));
  assert.deepEqual(radios.map((d) => d.getAttribute('aria-checked')), ['false', 'true', 'false'], 'the level that applies is the checked one when the model lacks the chosen');
  assert.ok(text(piece).includes(tr('effortPicker.applied', { chosen: tr('effortShort.medium' as never), applied: tr('effortShort.high' as never) })), text(piece));
  assert.equal(piece.querySelector('[role="switch"]'), null, 'no ultracode for OpenCode');
  server.calls.length = 0;
  await act(async () => { radios[2]!.click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(server.to('POST /api/sessions/s1/effort').map((c) => c.body), [{ effort: 'max', ultracode: false }]);
  await open('bt-model-btn');
  await open('bt-perm-btn');
  assert.equal(box.querySelector('.bt-mode-popover .bt-effort-section'), null, 'no effort in the permissions menu');
  assert.equal(box.querySelector(`.bt-mode-popover [role="switch"][aria-label="${tr('effortPicker.ultracode')}"]`), null, 'no ultracode in the permissions menu');
});

test('a model known to take no effort says so, with no levels', async () => {
  await draw(summaryOf({ id: 's1', assistant: 'opencode', modelRef: 'opencode/none', provider: 'opencode', effort: 'medium' }));
  await open('bt-model-btn');
  const piece = box.querySelector('.bt-model-popover .bt-effort-section')!;
  assert.ok(text(piece).includes(tr('effortPicker.noEffort')));
  assert.equal(piece.querySelector('[role="radio"]'), null);
});

test('a model not seen yet: every level, said not confirmed for this model', async () => {
  await draw(summaryOf({ id: 's1', assistant: 'opencode', modelRef: 'opencode/other', provider: 'opencode', effort: null }));
  await open('bt-model-btn');
  const piece = box.querySelector('.bt-model-popover .bt-effort-section')!;
  assert.equal(piece.querySelectorAll('[role="radio"]').length, 5);
  assert.ok(text(piece).includes(tr('effortPicker.unconfirmed')));
});

test('a Claude Code session: the same piece, with ultracode for a model that takes it', async () => {
  catalog.value = { ...catalog.value, models: [{ value: 'opus', displayName: 'Opus', description: '', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }] };
  defaults.value = { ...defaults.value };
  await draw(summaryOf({ id: 's1', modelRef: 'claude/opus', effort: 'high' }));
  await open('bt-model-btn');
  const piece = box.querySelector('.bt-model-popover .bt-effort-section')!;
  assert.equal(piece.querySelectorAll('[role="radio"]').length, 5);
  const ultra = piece.querySelector<HTMLButtonElement>('[role="switch"]');
  assert.ok(ultra, 'ultracode with Claude Code');
  server.calls.length = 0;
  await act(async () => { ultra!.click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(server.to('POST /api/sessions/s1/effort').map((c) => c.body), [{ effort: 'high', ultracode: true }], 'the chosen level kept');
});

test('a proposal of OpenCode with a model picked on its card: the default effort only when OpenCode serves the default, translated', async () => {
  const { runSettings } = await import('../web/src/session-proposal-actions.ts');
  const { allProviders } = await import('../web/src/models.ts');
  const before = defaults.value;
  try {
    defaults.value = { ...before, model: 'claude/opus', effort: 'max', ultracode: true };
    assert.deepEqual(runSettings('opencode/deep', 'opencode'), {}, 'Claude Code\'s default: its effort is not for this model');
    defaults.value = { ...before, model: 'opencode/deep', effort: 'medium', ultracode: false };
    assert.deepEqual(runSettings('opencode/deep', 'opencode'), { effort: 'medium' });
    assert.deepEqual(runSettings('opencode/none', 'opencode'), {}, 'a model that takes none');
    assert.deepEqual(runSettings(null, 'opencode'), {}, 'no model of its own');
    void allProviders;
  } finally { defaults.value = before; }
});
