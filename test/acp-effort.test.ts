import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AcpEngine } from '../src/engine/acp/acp-engine.ts';
import { translateEffort } from '../src/shared/models.ts';
import type { Effort, EngineEvent } from '../src/shared/events.ts';
import type { AcpDescriptor } from '../src/engine/acp/descriptor.ts';
import type { LaunchOptions } from '../src/engine/engine.ts';
import { OPENCODE_DESCRIPTOR } from '../src/engine/acp/opencode.ts';
import { SESSION_STEERING } from '../src/engine/acp/extensions.ts';
import { fakeAgent, type FakeAgentOptions } from './fake-acp-agent.ts';

/**
 * The effort in an ACP session, as OpenCode 2.3 offers it: an option of category
 * `thought_level`, only for the model chosen now, with that model's own values. Battuta's level is
 * translated to the model's in the engine (the nearest above, else below), applied at the start, on
 * each change of effort and after each change of model, and said back with the model's levels.
 * The category is the descriptor's: one that names none sends no effort.
 */
const descriptor: AcpDescriptor = { id: 'fake-acp', command: 'none', args: [], battutaToolPrefix: null, asksBeforeEdits: true, effortCategory: 'thought_level' };
const MODELS = ['p/hml', 'p/full', 'p/hm', 'p/off', 'p/none'];
const EFFORTS: NonNullable<FakeAgentOptions['efforts']> = {
  'p/hml': { values: ['low', 'high', 'max', 'default'], current: 'default' },
  'p/full': { values: ['low', 'medium', 'high', 'xhigh', 'max', 'default'], current: 'default' },
  'p/hm': { values: ['high', 'max'], current: 'high' },
  'p/off': { values: ['none', 'minimal', 'default'], current: 'default' },
};
const modelOption = { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'p/hml', options: MODELS.map((m) => ({ value: m, name: m })) } as never;

async function start(o: { model?: string; effort?: Effort; efforts?: FakeAgentOptions['efforts']; descriptor?: AcpDescriptor; agent?: FakeAgentOptions; launch?: Partial<LaunchOptions> } = {}) {
  const agent = fakeAgent({ configOptions: [modelOption], efforts: o.efforts ?? EFFORTS, ...o.agent });
  const engine = new AcpEngine({ descriptor: o.descriptor ?? descriptor, connect: async () => agent.link, version: '0' });
  const events: EngineEvent[] = [];
  const h = await engine.launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: 'default', env: {}, ...(o.model ? { model: o.model } : {}), ...(o.effort ? { effort: o.effort } : {}), ...o.launch }, {
    onEvent: (e) => events.push(e), onPermission: async () => ({ behavior: 'allow' }), onQuestion: async () => ({ deny: 'x' }),
  });
  const sets = () => agent.log.filter((x) => x.method === 'session/set_config_option').map((x) => { const p = x.params as { configId: string; value: string }; return `${p.configId}=${p.value}`; });
  const efforts = () => events.filter((e): e is Extract<EngineEvent, { type: 'effort' }> => e.type === 'effort');
  return { agent, h, events, sets, efforts, last: () => efforts().at(-1) };
}

test('translateEffort: the same level, else the nearest above, else below; none when nothing is on the scale', () => {
  assert.equal(translateEffort('medium', ['low', 'high', 'max', 'default']), 'high');
  assert.equal(translateEffort('medium', ['low', 'medium', 'high']), 'medium');
  assert.equal(translateEffort('max', ['low', 'high']), 'high');
  assert.equal(translateEffort('low', ['high', 'max']), 'high');
  assert.equal(translateEffort('xhigh', ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'default']), 'xhigh');
  assert.equal(translateEffort('medium', ['none', 'minimal', 'default']), null);
  assert.equal(translateEffort('medium', []), null);
});

test('at the start: a level the model lacks goes to the nearest one, and the engine says which it applied', async () => {
  const s = await start({ model: 'p/hml', effort: 'medium' });
  try {
    assert.deepEqual(s.sets(), ['model=p/hml', 'effort=high']);
    assert.deepEqual(s.last(), { type: 'effort', model: 'p/hml', levels: ['low', 'high', 'max'], applied: 'high' });
    const full = await start({ model: 'p/full', effort: 'medium' });
    try {
      assert.deepEqual(full.sets(), ['model=p/full', 'effort=medium']);
      assert.equal(full.last()?.applied, 'medium');
    } finally { await full.h.close(100); }
  } finally { await s.h.close(100); }
});

test('the said event comes after init, so the session is started when it is read', async () => {
  const s = await start({ model: 'p/hml', effort: 'high' });
  try {
    const kinds = s.events.map((e) => e.type);
    assert.ok(kinds.indexOf('init') < kinds.indexOf('effort'), kinds.join(','));
  } finally { await s.h.close(100); }
});

test('a change of model mid-session applies the chosen effort again, translated for the new model', async () => {
  const s = await start({ model: 'p/full', effort: 'medium' });
  try {
    await s.h.setModel!('p/hm');
    assert.deepEqual(s.sets(), ['model=p/full', 'effort=medium', 'model=p/hm']);
    // p/hm starts at «high», the translation of «medium»: nothing to send, and said.
    assert.deepEqual(s.last(), { type: 'effort', model: 'p/hm', levels: ['high', 'max'], applied: 'high' });
    await s.h.setModel!('p/hml');
    assert.deepEqual(s.sets().slice(3), ['model=p/hml', 'effort=high']);
    assert.equal(s.last()?.applied, 'high');
  } finally { await s.h.close(100); }
});

test('no effort chosen: a change of model leaves the model\'s own value, and says it', async () => {
  const s = await start({ model: 'p/full' });
  try {
    assert.deepEqual(s.sets(), ['model=p/full']);
    assert.deepEqual(s.last(), { type: 'effort', model: 'p/full', levels: ['low', 'medium', 'high', 'xhigh', 'max'], applied: null });
    await s.h.setModel!('p/hm');
    assert.deepEqual(s.sets(), ['model=p/full', 'model=p/hm']);
    assert.equal(s.last()?.applied, 'high', 'the model starts at high: that is what applies');
  } finally { await s.h.close(100); }
});

test('setEffort mid-session translates, and null puts back the model\'s default', async () => {
  const s = await start({ model: 'p/hml' });
  try {
    await s.h.setEffort('medium', false);
    assert.deepEqual(s.sets().slice(1), ['effort=high']);
    await s.h.setEffort(null, false);
    assert.deepEqual(s.sets().slice(1), ['effort=high', 'effort=default']);
    assert.equal(s.last()?.applied, null);
    // A model with no «default»: the value it gave when it was chosen.
    await s.h.setModel!('p/hm');
    await s.h.setEffort('max', false);
    await s.h.setEffort(null, false);
    assert.deepEqual(s.sets().slice(3), ['model=p/hm', 'effort=max', 'effort=high']);
    assert.equal(s.last()?.applied, 'high');
  } finally { await s.h.close(100); }
});

test('a model whose levels are all off the scale takes no effort: nothing is sent, and the dropped level is said', async () => {
  const s = await start({ model: 'p/off', effort: 'medium' });
  try {
    assert.deepEqual(s.sets(), ['model=p/off']);
    assert.deepEqual(s.last(), { type: 'effort', model: 'p/off', levels: [], applied: null, dropped: 'medium' });
  } finally { await s.h.close(100); }
});

test('a model with no effort option says so (levels null), and the chosen effort is kept for the next model', async () => {
  const s = await start({ model: 'p/none', effort: 'medium' });
  try {
    assert.deepEqual(s.sets(), ['model=p/none']);
    assert.deepEqual(s.last(), { type: 'effort', model: 'p/none', levels: null, applied: null, dropped: 'medium' });
    await s.h.setModel!('p/hml');
    assert.deepEqual(s.sets().slice(1), ['model=p/hml', 'effort=high']);
    assert.equal(s.last()?.applied, 'high');
  } finally { await s.h.close(100); }
});

test('an agent that offers no effort for any model: levels null, nothing sent, no error', async () => {
  const s = await start({ model: 'p/hml', effort: 'high', efforts: {} });
  try {
    assert.deepEqual(s.sets(), ['model=p/hml']);
    assert.equal(s.last()?.levels, null);
    await s.h.setEffort('low', false);
    await s.h.setEffort(null, false);
    assert.deepEqual(s.sets(), ['model=p/hml']);
  } finally { await s.h.close(100); }
});

test('an explicit change is always answered, even when the level in force does not move', async () => {
  const s = await start({ model: 'p/hm', effort: 'medium' });
  try {
    const before = s.efforts().length;
    await s.h.setEffort('low', false);
    assert.equal(s.efforts().length, before + 1, 'low translates to high too: said again all the same');
    assert.equal(s.last()?.applied, 'high');
    await s.h.setModel!('p/hm');
    assert.equal(s.efforts().length, before + 2);
  } finally { await s.h.close(100); }
});

test('a change of effort the agent refuses: the level chosen before stays, what is in force is said, and the error goes back', async () => {
  const s = await start({ model: 'p/full', effort: 'medium', agent: { effortRefused: ['xhigh'] } });
  try {
    const before = s.efforts().length;
    await assert.rejects(s.h.setEffort('xhigh', false), 'the agent\'s error goes back to whoever asked');
    assert.deepEqual(s.sets(), ['model=p/full', 'effort=medium', 'effort=xhigh']);
    assert.equal(s.efforts().length, before + 1, 'said, even though nothing in force moved');
    assert.deepEqual(s.last(), { type: 'effort', model: 'p/full', levels: ['low', 'medium', 'high', 'xhigh', 'max'], applied: 'medium' });
    // The level chosen before is the one the next model gets (medium → high on p/hml; xhigh would be max).
    await s.h.setModel!('p/hml');
    assert.deepEqual(s.sets().slice(3), ['model=p/hml', 'effort=high']);
    assert.equal(s.last()?.applied, 'high');
  } finally { await s.h.close(100); }
});

test('a change of model whose effort the agent refuses: the model changes all the same, what is in force is said, no error', async () => {
  const s = await start({ model: 'p/full', effort: 'medium', agent: { effortRefused: ['high'] } });
  try {
    await s.h.setModel!('p/hml');
    assert.deepEqual(s.sets(), ['model=p/full', 'effort=medium', 'model=p/hml', 'effort=high']);
    // p/hml stays at its own value, «default», which is no level on the scale.
    assert.deepEqual(s.last(), { type: 'effort', model: 'p/hml', levels: ['low', 'high', 'max'], applied: null });
  } finally { await s.h.close(100); }
});

test('a change of model and of effort at once: each reads what the other left, and nothing is refused', async () => {
  const s = await start({ model: 'p/full', effort: 'medium' });
  try {
    await Promise.all([s.h.setModel!('p/hm'), s.h.setEffort('low', false)]);
    // The effort is applied to p/hm (low → high), never sent as «low» to a model that lacks it.
    assert.ok(!s.sets().slice(2).includes('effort=low'), s.sets().join(','));
    assert.equal(s.last()?.model, 'p/hm');
    assert.equal(s.last()?.applied, 'high');
  } finally { await s.h.close(100); }
});

test('a descriptor that names no effort category sends no effort, even when the agent offers one: the chosen level is said dropped', async () => {
  const { effortCategory: _, ...plain } = descriptor;
  const s = await start({ model: 'p/hml', effort: 'medium', descriptor: plain });
  try {
    assert.deepEqual(s.sets(), ['model=p/hml']);
    assert.deepEqual(s.last(), { type: 'effort', model: 'p/hml', levels: null, applied: null, dropped: 'medium' });
    await s.h.setEffort('high', false);
    await s.h.setModel!('p/full');
    await s.h.setEffort(null, false);
    assert.deepEqual(s.sets(), ['model=p/hml', 'model=p/full'], 'only the model, never the effort');
  } finally { await s.h.close(100); }
});

test('the category is the descriptor\'s: another than thought_level works the same, and a category the agent does not use sends nothing', async () => {
  const reasoning = { ...descriptor, effortCategory: 'reasoning' };
  const s = await start({ model: 'p/hml', effort: 'medium', descriptor: reasoning, agent: { effortCategory: 'reasoning' } });
  try {
    assert.deepEqual(s.sets(), ['model=p/hml', 'effort=high']);
    assert.deepEqual(s.last(), { type: 'effort', model: 'p/hml', levels: ['low', 'high', 'max'], applied: 'high' });
    await s.h.setEffort('max', false);
    assert.deepEqual(s.sets().slice(2), ['effort=max']);
  } finally { await s.h.close(100); }
  // The descriptor names thought_level; the agent offers its effort under another category.
  const other = await start({ model: 'p/hml', effort: 'medium', agent: { effortCategory: 'reasoning' } });
  try {
    assert.deepEqual(other.sets(), ['model=p/hml']);
    assert.deepEqual(other.last(), { type: 'effort', model: 'p/hml', levels: null, applied: null, dropped: 'medium' });
  } finally { await other.h.close(100); }
});

for (const [how, launch] of [
  ['session/load', { resume: true, assistantSessionId: 'agent-old' }],
  ['session/resume', { resume: true, assistantSessionId: 'agent-old', chatKept: true }],
] as const) {
  test(`a resumed session (${how}) applies the chosen effort as a new one does, and says it after init`, async () => {
    const s = await start({ model: 'p/hml', effort: 'medium', agent: { loadSession: true, resume: true }, launch });
    try {
      assert.ok(s.agent.log.some((l) => l.method === how), `resumed with ${how}`);
      assert.ok(!s.agent.log.some((l) => l.method === 'session/new'));
      assert.deepEqual(s.sets(), ['model=p/hml', 'effort=high']);
      assert.deepEqual(s.last(), { type: 'effort', model: 'p/hml', levels: ['low', 'high', 'max'], applied: 'high' });
      const kinds = s.events.map((e) => e.type);
      assert.ok(kinds.indexOf('init') < kinds.indexOf('effort'), kinds.join(','));
    } finally { await s.h.close(100); }
  });
}

test('OpenCode\'s descriptor names its effort category and its steering extension', () => {
  assert.equal(OPENCODE_DESCRIPTOR.effortCategory, 'thought_level');
  assert.equal(OPENCODE_DESCRIPTOR.steering, SESSION_STEERING);
});
