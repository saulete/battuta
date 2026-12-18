import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitEffort, opencodeEfforts, type EffortSources } from '../src/core/opencode-effort.ts';
import { routineRoutes } from '../src/server/routes/routines.ts';
import { HttpError } from '../src/server/http.ts';
import type { Effort } from '../src/shared/events.ts';

/**
 * The effort a routine or a proposed session of OpenCode is saved with: the levels its engine gave
 * for that model win, then the provider's; the level is translated to them as the engine would, or
 * refused when the model is known to take none; not known, as given.
 */
const sources = (seen: boolean, models: Record<string, Effort[] | null>, provider: Record<string, { known: boolean; efforts: string[] }> = {}): EffortSources => ({
  levels: async () => ({ seen, models }),
  providerEfforts: async (p, m) => provider[`${p}/${m}`] ?? null,
});

test('the engine\'s levels win over the provider\'s; a model with none is known only once OpenCode gave levels', async () => {
  const d = sources(true, { 'openai/a': ['low', 'high'], 'openai/b': null }, { 'openai/a': { known: true, efforts: ['low', 'medium', 'high'] }, 'openai/c': { known: true, efforts: ['minimal', 'low', 'medium'] }, 'openai/d': { known: false, efforts: ['low', 'medium', 'high', 'xhigh', 'max'] } });
  assert.deepEqual(await opencodeEfforts('openai/a', d), { known: true, levels: ['low', 'high'] });
  assert.deepEqual(await opencodeEfforts('openai/b', d), { known: true, levels: [] });
  assert.deepEqual(await opencodeEfforts('openai/c', d), { known: true, levels: ['low', 'medium'] }, 'the provider\'s, on the scale');
  assert.deepEqual(await opencodeEfforts('openai/d', d), { known: false, levels: [] }, 'the provider does not know');
  assert.deepEqual(await opencodeEfforts('opencode/free', d), { known: false, levels: [] });
  const notSeen = sources(false, { 'openai/b': null }, { 'openai/b': { known: true, efforts: ['high'] } });
  assert.deepEqual(await opencodeEfforts('openai/b', notSeen), { known: true, levels: ['high'] }, 'not seen yet: the provider\'s');
});

test('fitEffort: translated as the engine would, refused when the model takes none, as given otherwise', async () => {
  const d = sources(true, { 'openai/a': ['low', 'high', 'max'], 'openai/b': null, 'openai/off': [] });
  assert.deepEqual(await fitEffort('opencode', 'openai/a', 'medium', d), { effort: 'high' });
  assert.deepEqual(await fitEffort('opencode', 'openai/a', 'low', d), { effort: 'low' });
  assert.deepEqual(await fitEffort('opencode', 'openai/b', 'medium', d), { refused: true });
  assert.deepEqual(await fitEffort('opencode', 'openai/off', 'medium', d), { refused: true });
  assert.deepEqual(await fitEffort('opencode', 'openai/unknown', 'medium', d), { effort: 'medium' });
  assert.deepEqual(await fitEffort('opencode', undefined, 'medium', d), { effort: 'medium' }, 'no model: the engine translates at the start');
  assert.deepEqual(await fitEffort('opencode', 'openai/a', null, d), { effort: undefined });
  assert.deepEqual(await fitEffort('claude-code', 'openai/b', 'medium', d), { effort: 'medium' }, 'Claude Code\'s as before');
  assert.deepEqual(await fitEffort(null, 'openai/b', 'medium', d), { effort: 'medium' });
});

test('editing a routine of OpenCode saves the translated level, or refuses one its model takes none of', async () => {
  const routine = { id: 'r1', kind: 'ai', assistant: 'opencode', model: 'openai/a', effort: 'low', projectPath: '/p' };
  const updates: unknown[] = [];
  const fit = async (assistant: string | null | undefined, model: string | null | undefined, effort: Effort | null | undefined) => {
    const f = await fitEffort(assistant as never, model, effort, sources(true, { 'openai/a': ['low', 'high', 'max'], 'openai/b': null }));
    if ('refused' in f) throw new HttpError(409, 'effort-unavailable');
    return f.effort;
  };
  const routes = routineRoutes({
    routines: { view: () => ({ routines: [routine] }), update: async (_id: string, c: unknown) => { updates.push(c); } } as never,
    sessionExists: () => true, checkMode: () => {}, fitEffort: fit,
  } as never);
  const edit = routes.find((r) => r.method === 'POST' && r.path === '/api/routines/:id')!;
  const res = { writeHead: () => res, setHeader: () => {}, end: () => {} };
  const call = async (body: unknown): Promise<void> => edit.handler({ res, params: { id: 'r1' }, body: async (schema: { parse: (v: unknown) => unknown }) => schema.parse(body) } as never);
  await call({ effort: 'medium' });
  assert.deepEqual(updates.at(-1), { effort: 'high' });
  // A new model without the level: refused before anything is saved.
  await assert.rejects(call({ model: 'openai/b' }), (e: unknown) => e instanceof HttpError && e.status === 409 && e.message === 'effort-unavailable');
  assert.equal(updates.length, 1);
  // Nothing about effort, model or assistant: untouched.
  await call({ name: 'otra' });
  assert.deepEqual(updates.at(-1), { name: 'otra' });
});
