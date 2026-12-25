import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { button, buttons, failure, fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { WorktreeView } from '../web/src/api.ts';

type MergeBlock = NonNullable<WorktreeView['mergeBlock']>;

/**
 * Saving a session's work without the developer tools: «copia de trabajo», «Guardar en el
 * proyecto», the same steps with the same confirmation, and never without saying there is work not
 * saved. With the tools, the words of always.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { sessions, projects, parkedWorktrees } = await import('../web/src/sessions.ts');
const { confirmState } = await import('../web/src/confirm.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { GitPill, GitPillPanel, gitPillLabel } = await import('../web/src/components/GitPill.tsx');
const { MergeAction, mergeReason, confirmMerge } = await import('../web/src/components/MergeAction.tsx');
const { mergeFacts, stoppedText } = await import('../web/src/worktree-facts.ts');
const { sessionSub } = await import('../web/src/components/ProjectSessions.tsx');
const { FinishedCard } = await import('../web/src/screens/session-pane/strips.tsx');
const { deleteCopyNote } = await import('../web/src/components/SessionActions.tsx');
const { InboxWorkspace } = await import('../web/src/inbox/index.ts');

const core = ['sessions', 'yourTurn', 'projects', 'files', 'search', 'models', 'settings'];
const use = (lang: 'es' | 'en', technical: boolean) => {
  appState.value = stateOf({ lang, modules: { profile: technical ? 'development' : 'office', start: technical ? 'development' : 'office', on: technical ? [...core, 'terminal', 'vcs', 'worktrees'] : core, ask: false } as never });
};
const box = document.createElement('div');
document.body.append(box);
const draw = async (node: Parameters<typeof render>[0]) => { await act(async () => { render(null, box); render(node, box); }); for (let i = 0; i < 3; i++) await act(async () => { await settle(); }); };
const WT = '/w/tienda/.battuta-worktrees/limpia';
const wt = (over: Partial<WorktreeView> = {}): WorktreeView => ({
  path: WT, repo: '/w/tienda', branch: 'worktree-limpia', locked: false, clean: true, merged: false, parked: false, trashedUntil: null,
  canMergeHere: true, mainProtected: false, changed: 0, ahead: 4, mergeBlock: null, session: { id: 'wt', name: 'limpia' }, ...over,
});
/** The words of git the Office profile must not meet. */
const GIT = /worktree|commit|\bmain\b|\brama\b|\bbranch\b|\bmerge|juntar|juntad|stash|\bPR\b|[±↑]/i;
const plain = (said: string, what: string) => assert.doesNotMatch(said, GIT, what);

const BLOCKS: MergeBlock[] = [
  { reason: 'conflicts' }, { reason: 'no-branch' }, { reason: 'worktree-busy', who: 'ana' }, { reason: 'main-busy', who: 'ana' }, { reason: 'main-busy', who: null },
  { reason: 'main-dirty', who: { id: 'x', name: 'ana' } }, { reason: 'main-dirty', who: null }, { reason: 'not-on-main', branch: 'otra' }, { reason: 'not-on-main', branch: null },
  { reason: 'uncommitted' }, { reason: 'protected' },
] as MergeBlock[];

test('Office: the pill, its panel and every reason say it in plain words, in both languages, and the steps are the same ones', async () => {
  projects.value = [{ id: 'p1', path: '/w/tienda', name: 'tienda' } as never];
  for (const lang of ['es', 'en'] as const) {
    use(lang, false);
    const tr = t.value;
    for (const w of [wt(), wt({ ahead: 1 }), wt({ changed: 1, clean: false }), wt({ changed: 3, clean: false })]) {
      plain(gitPillLabel(w, tr), 'the pill');
      plain(mergeFacts(w, tr), 'its facts');
      assert.match(mergeFacts(w, tr), /\d/, 'how much is not saved is said');
      await draw(h(GitPill, { git: { w, refresh: () => {} }, onOpenGit: () => {}, short: true }));
      const pill = box.querySelector('.git-pill')!;
      plain(text(pill), 'short');
      if (!w.changed) assert.match(text(pill), lang === 'es' ? /por llevar/ : /to take/, 'the pill says what is left as its panel does');
      plain(pill.getAttribute('aria-label')!, 'its name');
    }
    for (const mergeBlock of BLOCKS) {
      const w = wt({ canMergeHere: false, mergeBlock, changed: 1, clean: false });
      plain(mergeReason(w, tr), JSON.stringify(mergeBlock));
      await draw(h(GitPillPanel, { git: { w, refresh: () => {} }, onOpenGit: () => {}, close: () => {} }));
      plain(text(box), `panel: ${JSON.stringify(mergeBlock)}`);
      const inOffice = buttons(box).length;
      // The same buttons as with the tools, «Ver cambios» aside (its tab is off here, as before).
      use(lang, true);
      await draw(h(MergeAction, { w, menu: true }));
      assert.equal(inOffice, buttons(box).length, `no step taken away: ${JSON.stringify(mergeBlock)}`);
      use(lang, false);
    }
    // Which copy it is stays at hand.
    await draw(h(GitPillPanel, { git: { w: wt(), refresh: () => {} }, onOpenGit: () => {}, close: () => {} }));
    assert.equal(box.querySelector('.git-pill-note [title]')!.getAttribute('title'), WT);
    plain(stoppedText(tr, lang, 1_000, 7_200_000)!, 'stopped');
  }
});

test('Office: «Guardar en el proyecto» asks the same confirmation and does the same as «Juntar con main»', async () => {
  use('es', false);
  let sent: unknown = null;
  server.routes['POST /api/worktrees/merge'] = (c: { body: unknown }) => { sent = c.body; return { ok: true, push: null }; };
  await draw(h(MergeAction, { w: wt() }));
  assert.equal(text(buttons(box)[0]), 'Guardar en el proyecto');
  for (const mainDirty of [0, 2]) {
    await act(async () => { confirmState.value = null; confirmMerge(wt({ mainDirty })); });
    const c = confirmState.value!;
    assert.equal(c.action, 'Guardar en el proyecto');
    plain(`${c.title} ${c.body}`, 'the dialog');
    assert.match(String(c.body), /«limpia»/, 'which copy, by the name it was made with');
    assert.match(String(c.body), /carpeta del proyecto/, 'where it goes');
    if (mainDirty) assert.match(String(c.body), /a medio guardar; no se toca/, 'the notice stays');
  }
  await act(async () => { confirmState.value = null; button(box, 'Guardar en el proyecto').click(); });
  await act(async () => { await confirmState.value!.onYes(); });
  assert.deepEqual(sent, { repo: '/w/tienda', path: WT });
});

test('Office: a session in its copy says so without the name of a branch, and the stopped copies in Te toca too', async () => {
  use('es', false);
  const s = summaryOf({ id: 'wt', name: 'limpia', cwd: WT, projectPath: '/w/tienda' });
  assert.match(sessionSub(s, [s]).sub, /en su copia de trabajo/);
  sessions.value = [];
  parkedWorktrees.value = [wt({ parked: true, stoppedSince: 1 }), wt({ path: `${WT}2`, parked: true, stoppedSince: 1, clean: false, changed: 1 })];
  location.hash = '#/your-turn';
  await draw(h(InboxWorkspace, {}));
  const row = [...box.querySelectorAll<HTMLButtonElement>('.bt-inbox-turn .ds-row')].find((b) => text(b).includes('2 copias de trabajo paradas'))!;
  assert.ok(row, text(box));
  await act(async () => { row.click(); });
  const detail = box.querySelector('.bt-turn-detail')!;
  plain(text(detail), 'its detail');
  assert.ok(buttons(detail).some((b) => text(b) === 'Guardar en el proyecto'));
  assert.match(text(detail), /con trabajo pendiente no se borra/, 'beside «Papelera 7 días»');
  await act(async () => { render(null, box); });
  parkedWorktrees.value = [];
});

test('Office: what is in its copy is said as kept there and still to take to the project, never as something about to be lost', async () => {
  for (const [lang, kept, left, scary] of [['es', /en su copia/i, /falta (llevar|terminar)/, /sin guardar/], ['en', /in its copy/i, /still to be (taken|finished)/, /not saved|unsaved/]] as const) {
    use(lang, false);
    const tr = t.value;
    const said = [mergeFacts(wt(), tr), mergeFacts(wt({ ahead: 1 }), tr), mergeFacts(wt({ ahead: 0, changed: 1, clean: false }), tr), mergeFacts(wt({ ahead: 0, changed: 3, clean: false }), tr),
      tr('worktree.reasonCommitsOffice'), tr('worktree.reasonDirtyOffice'), tr('tasks.notMergedWithMainOffice')];
    for (const x of said) { assert.match(x, kept, x); assert.match(x, left, x); assert.doesNotMatch(x, scary, x); }
    for (const key of ['inactive.kept.changesOffice', 'inactive.kept.unmergedOffice', 'inactive.kept.changes-and-unmergedOffice'] as const) {
      const x = tr(key, { changed: 2, ahead: 4 });
      assert.match(x, lang === 'es' ? /^se queda con/ : /^stays with/, x);
      assert.doesNotMatch(x, scary, x);
      plain(x, key);
    }
    const copy = { cwd: WT, projectPath: '/w/tienda' };
    assert.match(deleteCopyNote(copy), lang === 'es' ? /la copia se queda/ : /the copy stays/, 'deleting takes the conversation, not the work');
    plain(deleteCopyNote(copy), 'deleting');
    assert.equal(deleteCopyNote({ cwd: '/w/tienda', projectPath: '/w/tienda' }), '');
    use(lang, true);
    assert.equal(deleteCopyNote(copy), '', 'as always with the tools');
    assert.match(deleteCopyNote({ ...copy, status: 'open' }), lang === 'es' ? /Su worktree se queda/ : /Its worktree stays/, 'an open one is closed first: what happens to its worktree');
  }
});

test('«Ver cambios» of a finished session opens the version panel, and Ficheros without it', async () => {
  projects.value = [{ id: 'p1', path: '/w/tienda', name: 'tienda' } as never];
  server.routes['GET /api/projects/p1/worktree'] = wt();
  const s = summaryOf({ id: 'fin', name: 'limpia', cwd: WT, projectPath: '/w/tienda', status: 'open', state: 'idle', lastTurnOk: true, lastTurnAt: 5, unseen: true, queue: [] } as never);
  for (const [technical, tab] of [[true, 'git'], [false, 'files']] as const) {
    use('es', technical);
    const seen: string[] = [];
    await draw(h(FinishedCard, { s, onSeeChanges: (x: string) => { seen.push(x); } }));
    await act(async () => { button(box, t.value(technical ? 'card.seeChanges' : 'card.seeChangesOffice')).click(); });
    assert.deepEqual(seen, [tab]);
  }
  await act(async () => { render(null, box); });
});

test('saving to a project not trusted yet: the notice offers the trust itself, with what it brings and the same yes, and then asks to save again', async () => {
  const { toast } = await import('../web/src/toast.ts');
  const { ConfirmDialog } = await import('../web/src/components/ConfirmDialog.tsx');
  const print = 'a'.repeat(64);
  const sent: unknown[] = [];
  let trusted = false;
  let state: object = { trusted: false, fingerprint: print, items: [{ kind: 'hook', name: 'pre-commit' }] };
  server.routes['POST /api/worktrees/merge'] = () => { if (!trusted) return failure(409, 'repo-untrusted'); return { ok: true, push: null }; };
  server.routes['GET /api/routines/repo-trust/state'] = () => state;
  server.routes['POST /api/routines/repo-trust'] = (c: { body: unknown }) => { sent.push(c.body); trusted = true; };
  const turn = async () => { for (let i = 0; i < 3; i++) await act(async () => { await settle(); }); };
  for (const technical of [false, true]) {
    use('es', technical);
    const tr = t.value;
    trusted = false;
    sent.length = 0;
    await act(async () => { confirmState.value = null; confirmMerge(wt()); });
    await act(async () => { const c = confirmState.value!; confirmState.value = null; await c.onYes(); });
    assert.equal(toast.value?.text, tr(technical ? 'git.trust.refusedHere' : 'git.trust.refusedOffice'));
    if (!technical) plain(toast.value!.text, 'the notice');
    assert.doesNotMatch(toast.value!.text, /arriba/, 'nothing pointed at that is not there');
    await act(async () => { await toast.value!.actions![0]!.run(); });
    await draw(h(ConfirmDialog, {}));
    assert.match(text(document.body), /pre-commit/, 'what it brings, before the yes');
    assert.deepEqual(sent, [], 'nothing trusted by opening it');
    if (!technical) { plain(confirmState.value!.title, 'title'); plain(confirmState.value!.body, 'body'); }
    // «Cancelar»: nothing is trusted.
    await act(async () => { button(document.body, tr('life.cancel')).click(); });
    assert.deepEqual(sent, []);
    await act(async () => { await toast.value!.actions![0]!.run(); });
    await act(async () => { button(document.body, tr(technical ? 'git.trust.yes' : 'git.trust.yesOffice')).click(); });
    await turn();
    assert.deepEqual(sent, [{ projectPath: '/w/tienda', fingerprint: print }]);
    // The question a no opened waits a moment behind the one just closed.
    await act(async () => { await new Promise((r) => setTimeout(r, 350)); });
    assert.equal(confirmState.value?.action, tr(technical ? 'worktree.mergeHere' : 'worktree.mergeHereOffice'), 'and saving asks its own question again');
    await act(async () => { confirmState.value = null; });
  }
  // What it brings could not be read: said, and there is no yes to give.
  use('es', false);
  trusted = false;
  state = { trusted: false, fingerprint: '', items: [], unchecked: true };
  await act(async () => { confirmMerge(wt()); });
  await act(async () => { const c = confirmState.value!; confirmState.value = null; await c.onYes(); });
  await act(async () => { await toast.value!.actions![0]!.run(); });
  assert.equal(confirmState.value, null);
  assert.equal(toast.value?.text, t.value('git.trust.uncheckedOffice'));
  assert.match(toast.value!.text, /documentos se guardan igual/, 'what is saved as always is said');
  await act(async () => { render(null, box); toast.value = null; });
});

test('with the developer tools, the words of today', async () => {
  use('es', true);
  const tr = t.value;
  assert.equal(gitPillLabel(wt(), tr), '4 commits fuera de main');
  await draw(h(GitPill, { git: { w: wt(), refresh: () => {} }, onOpenGit: () => {}, short: true }));
  assert.equal(text(box.querySelector('.git-pill')), '↑4');
  await draw(h(MergeAction, { w: wt() }));
  assert.equal(text(buttons(box)[0]), 'Juntar con main');
  const s = summaryOf({ id: 'wt', name: 'limpia', cwd: WT, projectPath: '/w/tienda' });
  assert.match(sessionSub(s, [s]).sub, /en battuta\/limpia/);
  await act(async () => { render(null, box); });
});
