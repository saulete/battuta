import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView } from '../src/shared/api.ts';

/**
 * «✦ Nueva …» (4B, task 6): the empty canvas at `#/recipes/_new`, `#/routines/new` and
 * `#/library/_new`, with the box to tell the assistant on the right; a phone shows the box first;
 * `?tab=edit` is the form by hand. Made-up data.
 */

const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/library': { layers: [], proposals: [], bridge: null },
  'GET /api/recipes': { recipes: [], proposals: [], bridge: null },
  'GET /api/projects/p1/placement': { busyBy: null, existing: [], git: true },
  'POST /api/sessions': { id: 'n1' },
  'GET /api/sessions/n1': { summary: { id: 'n1', projectPath: '/w/tienda', cwd: '/w/tienda' } },
});

const { appState, route, routeId, routeQuery, t } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { NewPiece } = await import('../web/src/screens/automate-new.tsx');

const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 8; i++) await act(async () => { await settle(); }); };
const project: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 5 };

async function draw(hash: string, kind: 'recipe' | 'routine' | 'skill') {
  route.value = kind === 'routine' ? 'routines' : kind === 'recipe' ? 'recipes' : 'library';
  routeId.value = kind === 'routine' ? 'new' : '_new';
  const q = new URLSearchParams(hash.split('?')[1] ?? '');
  routeQuery.value = q;
  await act(async () => { render(h(NewPiece, { kind }), box); });
  await flush();
}

beforeEach(async () => {
  await act(async () => { render(null, box); });
  appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: { profile: 'office', start: 'office', on: ['routines', 'recipes', 'library'], ask: false } });
  projects.value = [project];
  server.calls.length = 0;
});

describe('the empty canvas of a new piece', () => {
  it('draws the canvas and the box, and sends the session with what it is for', async () => {
    await draw('#/recipes/_new', 'recipe');
    assert.ok(box.querySelector('.an-canvas .ds-canvas-bar'), 'the canvas bar');
    assert.match(text(box), new RegExp(tr('automate.newRecipe')));
    assert.match(text(box), /Una receta pide sus datos cada vez/);
    const area = box.querySelector<HTMLTextAreaElement>('.an-chat textarea')!;
    assert.ok(area, 'the box, to the right');
    await act(async () => { area.value = 'Un acta semanal'; area.dispatchEvent(new Event('input', { bubbles: true })); });
    await flush();
    const create = box.querySelector<HTMLButtonElement>('.bt-create-btn')!;
    await act(async () => { create.click(); });
    await flush();
    const sent = server.to('POST /api/sessions')[0]!.body as { text: string; automate?: string };
    assert.equal(sent.text, 'Un acta semanal');
    assert.equal(sent.automate, 'recipe', 'the server says what it will create');
    assert.equal(location.hash, '#/session/n1/automate?from=recipes', 'its Automatizar tab, with the section as origin');
  });

  it('a routine and a skill, each with its own document and origin', async () => {
    await draw('#/routines/new', 'routine');
    assert.match(text(box), new RegExp(tr('automate.newRoutine')));
    assert.match(text(box), /Una rutina hace lo mismo cuando toca/);
    await draw('#/library/_new', 'skill');
    assert.match(text(box), new RegExp(tr('automate.newSkill')));
    assert.match(text(box), /Una skill son instrucciones/);
  });

  it('«Rellenarlo a mano» and the Editar tab go to the form, with nothing spent', async () => {
    await draw('#/recipes/_new', 'recipe');
    const hand = [...box.querySelectorAll<HTMLButtonElement>('.an-canvas button')].find((b) => text(b) === tr('automate.newHand'))!;
    await act(async () => { hand.click(); });
    assert.equal(location.hash, '#/recipes/_new?tab=edit');
    // The tab does the same.
    location.hash = '#/recipes/_new';
    await draw('#/recipes/_new', 'recipe');
    const edit = [...box.querySelectorAll<HTMLButtonElement>('.ds-canvas-bar [role="tab"]')].find((b) => text(b) === tr('automate.canvas.edit'))!;
    await act(async () => { edit.click(); });
    assert.equal(location.hash, '#/recipes/_new?tab=edit');
  });

  it('?tab=edit draws the form by hand: the recipe editor, and the routine\'s', async () => {
    await draw('#/recipes/_new?tab=edit', 'recipe');
    assert.ok(box.querySelector('.re-page'), 'the recipe editor');
    assert.equal(text(box.querySelector('.re-page .ds-detail-title')), tr('recipes.editor.newRecipe'), 'the detail says what it is');
    assert.ok(box.querySelector('.re-page .ds-detail-meta')!.textContent!.includes(`${tr('recipes.title')}\u00a0·`), 'the way back keeps its dot');
    assert.equal(box.querySelector('.re-page .screen-head'), null, 'no page head above the detail');
    assert.equal(box.querySelector('.an-chat'), null, 'no box beside it');
    await draw('#/routines/new?tab=edit', 'routine');
    assert.ok(box.querySelector('.rn-page'), 'the routine form');
    assert.equal(text(box.querySelector('.rn-page .ds-detail-title')), tr('routines.new.title'), 'the detail says what it is');
    assert.ok(box.querySelector('.rn-page .ds-detail-meta')!.textContent!.includes(`${tr('routines.title')}\u00a0·`), 'the way back keeps its dot');
    assert.equal(box.querySelector('.rn-page .screen-title'), null, 'no page title above the detail');
    await draw('#/library/_new?tab=edit', 'skill');
    assert.ok(box.querySelector('.re-page'), 'the skill editor');
    assert.equal(text(box.querySelector('.re-page .ds-detail-title')), tr('recipes.editor.newSkill'), 'the detail says what it is');
  });
});
