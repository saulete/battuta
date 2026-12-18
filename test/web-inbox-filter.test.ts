import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * Te toca filtered by one project: the project lives in the address, so a reload, a link
 * and «atrás» keep it; its name is a chip with a keyboard's way out, and nothing of another
 * project is drawn.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, now, routeQuery } = await import('../web/src/store.ts');
const { sessions, projects, projectsLoaded } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { pendingDeliverables } = await import('../web/src/deliverables-turn.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { InboxWorkspace } = await import('../web/src/inbox/index.ts');
const { SessionsWorkspace } = await import('../web/src/screens/SessionsWorkspace.tsx');

const NOW = 1_700_000_000_000;
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

const project = (id: string, name: string, path: string) => ({
  id, name, path, exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: NOW,
});
const ask = (id: string, name: string, path: string) => summaryOf({
  id,
  name,
  projectPath: path,
  state: 'requires_action',
  asks: [{ id: `ask-${id}`, ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, rule: null, acceptEdits: false, createdAt: NOW }],
  updatedAt: NOW,
});

async function at(hash: string) {
  location.hash = hash;
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await settle();
}
async function draw() {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(InboxWorkspace, {}), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const titles = () => [...box.querySelectorAll('.bt-inbox-pane .ds-row .ds-row-title')].map((x) => text(x));

beforeEach(async () => {
  await act(async () => { render(null, box); });
  appState.value = stateOf({
    lang: 'es',
    modules: { profile: 'development', start: 'development', on: ['sessions', 'yourTurn', 'projects', 'routines', 'deliverables'], ask: false },
  });
  now.value = NOW;
  projectsLoaded.value = true;
  projects.value = [project('p1', 'Tienda', '/w/tienda'), project('p2', 'Blog', '/w/blog')] as typeof projects.value;
  sessions.value = [ask('uno', 'La tienda', '/w/tienda'), ask('dos', 'El blog', '/w/blog')];
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [], later: [] };
  pendingDeliverables.value = [];
  server.calls.length = 0;
});

describe('Te toca, one project', () => {
  it('the address keeps the filter, with the project’s name and only its work', async () => {
    await at('#/your-turn?project=p1');
    assert.equal(routeQuery.value.get('project'), 'p1');
    await draw();
    assert.deepEqual(titles(), ['La tienda']);
    assert.match(text(box.querySelector('.ds-chip')), /Tienda/);
    assert.equal(box.querySelector('.ds-chip-remove')?.getAttribute('aria-label'), tr('inbox.filterRemove', { name: 'Tienda' }));
    assert.equal(box.querySelector('.bt-inbox-pane .ds-col-count'), null, 'the title has no number: «Te esperan» says it');
    assert.equal(text(box.querySelector('[data-turn-group="waiting"] .ds-group-heading-title')).split(' · ').pop(), '1', 'the number is the project’s');
  });

  it('a reload and a link keep it; removing the chip goes back to all of them, and «atrás» returns', async () => {
    await at('#/your-turn?project=p1');
    await draw();
    assert.deepEqual(titles(), ['La tienda']);
    // A reload draws the same address again.
    await draw();
    assert.deepEqual(titles(), ['La tienda']);
    // The chip takes it away with a new step, so «atrás» comes back to it.
    await act(async () => { box.querySelector<HTMLButtonElement>('.ds-chip-remove')!.click(); });
    await settle(4);
    assert.equal(location.hash, '#/your-turn');
    assert.deepEqual(titles().sort(), ['El blog', 'La tienda']);
    assert.equal(box.querySelector('.ds-chip'), null);
    await at('#/your-turn?project=p1');
    assert.deepEqual(titles(), ['La tienda']);
  });

  it('an unknown or hidden project leaves the address and shows all of them, with no chip', async () => {
    projects.value = [project('p1', 'Tienda', '/w/tienda'), { ...project('p2', 'Blog', '/w/blog'), hidden: true }] as typeof projects.value;
    await at('#/your-turn?project=p2');
    await draw();
    assert.equal(location.hash, '#/your-turn', 'the filter that no longer names a project leaves the address');
    assert.equal(box.querySelector('.ds-chip'), null);
    assert.deepEqual(titles().sort(), ['El blog', 'La tienda']);
  });

  it('the Asistente and a row keep the project while it is open', async () => {
    await at('#/your-turn?project=p1');
    await draw();
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true }));
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await settle(4);
    });
    assert.equal(routeQuery.value.get('project'), 'p1', '⌘J keeps the project');
    assert.equal(routeQuery.value.get('guide'), '1');
    assert.deepEqual(titles(), ['La tienda'], 'the filter is still on');

    await act(async () => {
      box.querySelector<HTMLElement>('[data-turn-key="ask-uno"]')!.click();
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await settle(4);
    });
    assert.equal(routeQuery.value.get('project'), 'p1', 'opening a row keeps the project');
    assert.equal(routeQuery.value.get('guide'), null);
    assert.ok(box.querySelector('.bt-session-turn'), 'the row opens its sheet');
  });

  it('a session opened from the filtered list says so, and «‹ Te toca» returns to the same project', async () => {
    await at('#/your-turn?project=p1');
    await draw();
    await act(async () => {
      box.querySelector<HTMLElement>('[data-turn-key="ask-uno"]')!.click();
      window.dispatchEvent(new HashChangeEvent('hashchange'));
      await settle(4);
    });
    const seeChat = [...box.querySelectorAll<HTMLButtonElement>('.bt-session-turn button')].find((b) => text(b) === tr('inbox.seeChat'));
    assert.ok(seeChat, 'the session sheet has its way to the chat');
    await act(async () => { seeChat!.click(); });
    await settle(4);
    assert.equal(location.hash, '#/session/uno?from=inbox%3Ap1', 'the origin carries the project filter');

    await act(async () => { render(null, box); render(h(SessionsWorkspace, {}), box); });
    await settle(6);
    const back = box.querySelector<HTMLAnchorElement>('a.bt-session-back');
    assert.equal(back?.textContent?.trim().replace(/^‹\s*/, ''), tr('shell.inbox'));
    assert.equal(back?.getAttribute('href'), '#/your-turn?project=p1', 'back to the same list');
  });

  it('nothing in that project: the list says so, with its name', async () => {
    sessions.value = [ask('dos', 'El blog', '/w/blog')];
    await at('#/your-turn?project=p1');
    await draw();
    assert.equal(titles().length, 0);
    assert.match(text(box.querySelector('.bt-turn-empty')), new RegExp(tr('yourTurn.emptyProject', { name: 'Tienda' })));
  });
});
