import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, failure, fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { CheckView } from '../src/shared/api.ts';

/**
 * A forbidden place (spec 6) said on the page, in jsdom against a fake server: in
 * «Carpeta de este equipo», in Clonar and under the projects folder of Ajustes. Made-up paths only.
 */
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/clone/gh-repos': { repos: [] }, 'GET /api/clone/defaults': { dir: '/w' } });
const { appState, t, routeId, route } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Projects } = await import('../web/src/screens/Projects.tsx');
const { CloneBox } = await import('../web/src/components/CloneBox.tsx');
const { Settings } = await import('../web/src/screens/Settings.tsx');
const tr = t.value;

const built = MODULES.map((m) => m.id);
const git: CheckView = { id: 'git', ok: true, required: true, version: '2.50.0', detail: '/usr/bin/git' };
appState.value = stateOf({ lang: 'es', checks: [git], modules: { profile: 'custom', start: 'development', on: built, ask: false } });

const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 3; i++) await act(async () => { await settle(); }); };
async function type(input: HTMLInputElement, value: string) {
  await act(async () => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); });
}
async function click(el: Element) {
  await act(async () => { (el as HTMLElement).click(); });
  await flush();
}

test('«Carpeta de este equipo»: a forbidden place is said in the dialog, apart from a folder that is not there', async () => {
  await act(async () => { render(null, box); });
  route.value = 'projects';
  routeId.value = 'add';
  await act(async () => { render(h(Projects, {}), box); });
  await flush();
  await click(button(box, tr('projects.modeFolder')));
  const input = [...box.querySelectorAll<HTMLInputElement>('.add-dialog input')].find((i) => !!i.labels?.[0] && text(i.labels[0]) === tr('projects.folder'))!;
  server.routes['POST /api/projects'] = failure(400, 'forbidden');
  await type(input, '/w/home/.ssh');
  await click(button(box, tr('projects.addAndOpen')));
  assert.equal(text(box.querySelector('.add-dialog .ds-field-help--error')), tr('projects.forbidden'));
  assert.match(tr('projects.forbidden'), /no toca/);
  server.routes['POST /api/projects'] = failure(400, 'bad-folder');
  await click(button(box, tr('projects.addAndOpen')));
  assert.equal(text(box.querySelector('.add-dialog .ds-field-help--error')), tr('projects.badFolder'));
  await act(async () => { render(null, box); });
});

test('Clonar: a destination in a forbidden place is said in the box', async () => {
  await act(async () => { render(h(CloneBox, { onDone: () => {}, onCancel: () => {} }), box); });
  await flush();
  const [url, dest] = Array.from(box.querySelectorAll<HTMLInputElement>('input'));
  await type(url!, 'https://example.com/acme/tool.git');
  await type(dest!, '/w/home/.ssh/tool');
  server.routes['POST /api/clone'] = failure(400, 'forbidden');
  const added = server.to('POST /api/projects').length;
  await click(button(box, tr('clone.start')));
  assert.equal(text(box.querySelector('.error-box')), tr('clone.errors.forbidden'));
  assert.equal(server.to('POST /api/projects').length, added, 'a refused clone adds nothing');
  await act(async () => { render(null, box); });
});

test('Ajustes › the projects folder: a forbidden place is said under the field and not taken as saved', async () => {
  server.routes['GET /api/settings/general'] = { language: 'es', theme: 'light', cloneDir: '/w/Projects', dataDir: '/w/data', autostart: false };
  route.value = 'settings';
  routeId.value = 'folders';
  await act(async () => { render(h(Settings, {}), box); });
  await flush();
  const input = [...box.querySelectorAll<HTMLInputElement>('.st-section input')].find((i) => !!i.labels?.[0] && text(i.labels[0]) === tr('status.cloneDir'))!;
  assert.equal(input.value, '/w/Projects');
  server.routes['POST /api/settings/general'] = failure(400, 'forbidden');
  await type(input, '/w/home/.ssh');
  const save = button(box, tr('status.save'));
  await click(save);
  assert.equal(text(box.querySelector('.st-section .ds-field-help--error')), tr('settings.cloneDirForbidden'));
  assert.equal(input.getAttribute('aria-invalid'), 'true');
  assert.equal(save.disabled, false, 'still not saved: the value differs from the one kept');
  // Typing again clears it; a path that is not full has its own words.
  await type(input, 'relative');
  assert.equal(box.querySelector('.st-section .ds-field-help--error'), null);
  server.routes['POST /api/settings/general'] = failure(400, 'bad-folder');
  await click(button(box, tr('status.save')));
  assert.equal(text(box.querySelector('.st-section .ds-field-help--error')), tr('settings.cloneDirBad'));
  // Saved: no error.
  server.routes['POST /api/settings/general'] = () => undefined;
  await type(input, '/w/Elsewhere');
  await click(button(box, tr('status.save')));
  assert.equal(box.querySelector('.st-section .ds-field-help--error'), null);
  await act(async () => { render(null, box); });
});

test('an outside session in a forbidden place: readable, «Seguir en Battuta» off with the reason', async () => {
  const { OutsidePane } = await import('../web/src/screens/SessionPane.tsx');
  const id = '9a9a9a9a-0000-4000-8000-000000000001';
  const view = { id, cwd: '/w/home/.ssh', projectPath: '/w/home/.ssh', name: 'En la terminal', entrypoint: 'cli', automatic: false, handedOut: false, provider: null, alive: false, status: 'stopped', pid: null, lastActivity: 1, forbidden: true };
  server.routes[`GET /api/external/${id}`] = { view, items: [], waitingToAdopt: false, pending: null };
  route.value = 'outside';
  routeId.value = id;
  await act(async () => { render(h(OutsidePane, { outsideId: id, activeWork: null, workTabs: [], onSelectWork: () => {}, onAdopted: () => {}, onDeleted: () => {} }), box); });
  await flush();
  assert.equal(text(box.querySelector('.session-name')), 'En la terminal');
  const follow = button(box, tr('outside.follow'));
  assert.equal(follow.disabled, true);
  assert.equal(follow.getAttribute('title'), tr('outside.forbiddenReason'));
  assert.equal(server.to(`POST /api/external/${id}/adopt`).length, 0);
  await act(async () => { render(null, box); });
});

test('a routine proposal in a forbidden place: «Crear» says so, not a bare failure, and the card stays', async () => {
  const { ProposalCard } = await import('../web/src/components/ProposalCard.tsx');
  const { routinesView } = await import('../web/src/routines.ts');
  const { toast } = await import('../web/src/toast.ts');
  const draft = { name: 'Informe', kind: 'ai' as const, schedule: '0 9 * * 1-5', prompt: 'Resume lo de ayer' };
  routinesView.value = { routines: [], scheduled: [], attention: [], proposals: [{ id: 'p1', sessionId: 's1', projectPath: '/w/home/.ssh', draft, createdAt: 1 }] };
  server.routes['POST /api/routines/proposals/p1/accept'] = failure(400, 'forbidden');
  await act(async () => { render(h(ProposalCard, { item: { kind: 'proposal', id: 'p1', routine: draft, status: 'waiting' } }), box); });
  await flush();
  await click(button(box, tr('routines.proposal.create')));
  assert.equal(server.to('POST /api/routines/proposals/p1/accept').length, 1);
  assert.equal(toast.value?.text, tr('projects.forbidden'));
  toast.value = null;
  // The routine it was changing is gone: its own words, not a bare failure, and the card stays.
  server.routes['POST /api/routines/proposals/p1/accept'] = failure(409, 'unknown-routine');
  await click(button(box, tr('routines.proposal.create')));
  assert.equal(toast.peek()?.text, tr('routines.proposal.routineGone'));
  toast.value = null;
  assert.ok(button(box, tr('routines.proposal.create')), 'still there, to discard');
  await act(async () => { render(null, box); });
  routinesView.value = { routines: [], scheduled: [], attention: [], proposals: [] };
});

test('«Proponme qué automatizar» from a session in a forbidden place: the message, not a bare failure', async () => {
  const { SessionPane } = await import('../web/src/screens/SessionPane.tsx');
  const { sessions } = await import('../web/src/sessions.ts');
  const { toast } = await import('../web/src/toast.ts');
  const { go } = await import('../web/src/store.ts');
  await act(async () => { render(null, box); });
  const s = summaryOf({ id: 's-ssh', cwd: '/w/home/.ssh', projectPath: '/w/home/.ssh' });
  sessions.value = [s];
  server.routes[`GET /api/sessions/${s.id}`] = { summary: s, items: [], seq: 1 };
  server.routes['POST /api/sessions/s-ssh/messages'] = failure(400, 'forbidden');
  await act(async () => { go('session', s.id); });
  await act(async () => { render(h(SessionPane, { sessionId: s.id, activeWork: null, workTabs: [], splitNarrow: false, onSelectWork: () => {}, onOpenSession: () => {} }), box); });
  await flush();
  toast.value = null;
  await click(box.querySelector('.bt-session-more-btn')!);
  const propose = [...box.querySelectorAll<HTMLButtonElement>('.ds-popover .menu-item')].find((b) => b.firstChild?.textContent?.trim() === tr('session.automatePropose'));
  assert.ok(propose, `items: ${[...box.querySelectorAll('.ds-popover .menu-item')].map((b) => text(b)).join(' | ')}`);
  await click(propose);
  assert.equal((server.to('POST /api/sessions/s-ssh/messages')[0]!.body as { text: string }).text, tr('routine.proposePrompt'));
  assert.equal(toast.peek()?.text, tr('projects.forbidden'));
  toast.value = null;
  await act(async () => { render(null, box); });
  sessions.value = [];
});

test('«Cambiarlo con IA» opens the session that made it, even from a forbidden place', async () => {
  const { Routines } = await import('../web/src/screens/routines/index.ts');
  const r = { id: 'r1', name: 'Vieja', projectPath: '/w/home/.ssh', kind: 'script' as const, command: ['true'], schedule: '0 9 * * *', missed: 'skip' as const, notify: 'problems' as const, paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [] };
  server.routes['GET /api/routines'] = { routines: [r], scheduled: [], proposals: [], attention: [] };
  server.routes['POST /api/routines/r1/change'] = { sessionId: 'sc' };
  route.value = 'routines';
  routeId.value = 'r-r1';
  await act(async () => { render(h(Routines, {}), box); });
  await flush();
  // What it does is changed from its Ajustes tab, with the session that made it.
  const settings = [...box.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => text(b) === tr('automate.canvas.settings'));
  assert.ok(settings, 'the Ajustes tab');
  await click(settings);
  await click(button(box, tr('routines.settings.change')));
  assert.equal(location.hash, '#/session/sc?from=routines%3Ar-r1', 'the session that changes it, with its draft');
  assert.equal(server.calls.some((c) => c.path === '/api/routines/r1/change'), true, 'the server finds or opens the session');
  await act(async () => { render(null, box); });
  server.routes['GET /api/routines'] = EMPTY_STATE_ROUTES['GET /api/routines'];
});

test('Proyectos says how many projects are hidden for being in a forbidden place: one quiet line that unfolds, nothing to act on', async () => {
  const { projects } = await import('../web/src/sessions.ts');
  const off = { count: 2, projects: [{ name: '.claude', path: '/w/home/.claude' }, { name: 'repo', path: '/w/home/.ssh/repo' }] };
  server.routes['GET /api/projects/forbidden'] = off;
  route.value = 'projects';
  routeId.value = null;
  await act(async () => { render(h(Projects, {}), box); });
  await flush();
  const line = button(box, tr('projects.forbiddenMany', { n: 2 }));
  assert.equal(text(line), 'Oculto: 2 proyectos en un sitio que Battuta no toca');
  assert.equal(line.getAttribute('aria-expanded'), 'false');
  assert.equal(box.querySelector('.forbidden-projects [role="list"]'), null, 'folded');
  await click(line);
  assert.equal(line.getAttribute('aria-expanded'), 'true');
  const rows = Array.from(box.querySelectorAll('.forbidden-projects [role="listitem"]'));
  assert.deepEqual(rows.map((r) => text(r)), ['.claude /w/home/.claude', 'repo /w/home/.ssh/repo']);
  assert.equal(box.querySelectorAll('.forbidden-projects [role="list"] button, .forbidden-projects [role="list"] a').length, 0, 'no actions: never opened, hidden or renamed');

  // Asked again when the list changes: one left, said in the singular; none, no line.
  server.routes['GET /api/projects/forbidden'] = { count: 1, projects: [off.projects[0]] };
  await act(async () => { projects.value = [{ id: 'p1', path: '/w/shop', name: 'Tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }]; });
  await flush();
  assert.equal(text(box.querySelector('.forbidden-projects .hidden-link')), tr('projects.forbiddenOne'));
  server.routes['GET /api/projects/forbidden'] = { count: 0, projects: [] };
  await act(async () => { projects.value = []; });
  await flush();
  assert.equal(box.querySelector('.forbidden-projects'), null);
  // A failure says nothing either.
  server.routes['GET /api/projects/forbidden'] = failure(500, 'boom');
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Projects, {}), box); });
  await flush();
  assert.equal(box.querySelector('.forbidden-projects'), null);
  await act(async () => { render(null, box); });
  delete server.routes['GET /api/projects/forbidden'];
});
