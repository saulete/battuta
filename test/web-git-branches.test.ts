import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, failure, settle, stateOf, text, button, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * Ramas in the git panel: «Rama nueva» opens a dialog that validates the name as it is typed;
 * local branches other than the current, main or master can be deleted after a confirmation; a pushed
 * branch on GitHub offers a link to open a pull request. Made-up data, a fake server.
 */
mock.timers.enable({ apis: ['setInterval'] });
const P = '/api/panel/project/p1';
const status = (over: Record<string, unknown> = {}) => ({
  writable: true, branch: 'main', upstream: null, ahead: 0, behind: 0, files: [], pushTo: 'origin', prUrl: null,
  runners: { fingerprint: '', items: [], trusted: true, decided: true }, ...over,
});
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  [`GET ${P}/git/log`]: [],
  [`GET ${P}/git/branches`]: [{ name: 'main', current: true }],
  [`POST ${P}/git/switch`]: { out: '' },
  [`POST ${P}/git/delete-branch`]: { out: '' },
});
const { appState, t } = await import('../web/src/store.ts');
const { confirmState } = await import('../web/src/confirm.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { GitPanel } = await import('../web/src/panels/GitPanel.tsx');
const tr = () => t.value;
appState.value = stateOf({ lang: 'es' });
const box = document.createElement('div');
document.body.append(box);

const show = async (st: unknown, branches: unknown[] = [{ name: 'main', current: true }]) => {
  server.routes[`GET ${P}/git/status`] = st;
  server.routes[`GET ${P}/git/branches`] = branches;
  await act(async () => { render(null, box); });
  await act(async () => { render(h(GitPanel, { kind: 'project', id: 'p1', writable: true, roReason: null }), box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
};
const openManual = async () => {
  await act(async () => { button(box, tr()('git.manual')).click(); });
  await act(async () => { await settle(); });
};
const type = async (input: HTMLInputElement, value: string) => {
  await act(async () => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); });
};
const dialogButton = (label: string) => {
  const b = [...box.querySelectorAll<HTMLButtonElement>('.ds-dialog button')].find((x) => text(x) === label);
  assert.ok(b, `no dialog button «${label}»`);
  return b;
};
const buttonNamed = (label: string) => [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === label);

afterEach(async () => {
  await act(async () => { render(null, box); });
  server.calls.length = 0;
  confirmState.value = null;
  toast.value = null;
});

test('new branch dialog: a space explains why and disables create, an existing name too, a valid name creates and switches', async () => {
  await show(status(), [{ name: 'main', current: true }, { name: 'feat/otra', current: false }]);
  await openManual();
  await act(async () => { buttonNamed(tr()('git.newBranch'))!.click(); });
  const dialog = box.querySelector('.ds-dialog');
  assert.ok(dialog, 'the dialog opens instead of the browser prompt');
  const input = dialog.querySelector<HTMLInputElement>('input')!;
  assert.equal(dialogButton(tr()('git.createBranch')).disabled, true, 'nothing typed yet');
  await type(input, 'feat con espacio');
  assert.equal(dialogButton(tr()('git.createBranch')).disabled, true);
  assert.equal(text(dialog.querySelector('.ds-field-help--error')), tr()('git.newBranchInvalid'));
  for (const bad of ['-x', 'a..b']) {
    await type(input, bad);
    assert.equal(dialogButton(tr()('git.createBranch')).disabled, true, bad);
    assert.equal(text(dialog.querySelector('.ds-field-help--error')), tr()('git.newBranchInvalid'), bad);
  }
  await type(input, 'feat/otra');
  assert.equal(dialogButton(tr()('git.createBranch')).disabled, true);
  assert.equal(text(dialog.querySelector('.ds-field-help--error')), tr()('git.newBranchExists'));
  await type(input, 'feat/nueva');
  assert.equal(text(dialog.querySelector('.ds-field-help--error')), '');
  assert.equal(dialogButton(tr()('git.createBranch')).disabled, false);
  await act(async () => { dialogButton(tr()('git.createBranch')).click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(server.to(`POST ${P}/git/switch`).at(-1)!.body, { name: 'feat/nueva', create: true });
  assert.equal(box.querySelector('.ds-dialog'), null, 'the dialog closes');
});

test('delete branch: offered for local branches other than the current, main or master, after a confirmation, and it disappears', async () => {
  await show(status(), [
    { name: 'main', current: true },
    { name: 'feat/juntada', current: false },
    { name: 'feat/pendiente', current: false },
  ]);
  await openManual();
  const pick = box.querySelector<HTMLSelectElement>('select[aria-label="' + tr()('git.deleteBranchPick') + '"]');
  assert.ok(pick, 'the branch picker');
  assert.deepEqual([...pick.options].map((o) => o.value), ['feat/juntada', 'feat/pendiente'], 'every local branch not current, main or master is offered');
  await act(async () => { buttonNamed(tr()('git.deleteBranch'))!.click(); });
  assert.equal(confirmState.value?.title, tr()('git.confirmDeleteBranchTitle', { branch: 'feat/juntada' }));
  assert.equal(confirmState.value?.body, tr()('git.confirmDeleteBranchBody', { branch: 'feat/juntada' }));
  assert.equal(confirmState.value?.danger, true);
  server.routes[`POST ${P}/git/delete-branch`] = () => {
    server.routes[`GET ${P}/git/branches`] = [{ name: 'main', current: true }, { name: 'feat/pendiente', current: false }];
    return { out: '' };
  };
  await act(async () => { await confirmState.value!.onYes(); });
  await act(async () => { await settle(); });
  assert.deepEqual(server.to(`POST ${P}/git/delete-branch`).at(-1)!.body, { name: 'feat/juntada' });
  assert.deepEqual(
    [...box.querySelectorAll<HTMLSelectElement>('select[aria-label="' + tr()('git.deleteBranchPick') + '"]')].flatMap((s) => [...s.options].map((o) => o.value)),
    ['feat/pendiente'],
    'the deleted branch is gone and the other one stays offered',
  );
});

test('delete branch: a server refusal is shown with the exact wording and the branch stays in the panel', async () => {
  await show(status(), [{ name: 'main', current: true }, { name: 'feat/pendiente', current: false }]);
  await openManual();
  server.routes[`POST ${P}/git/delete-branch`] = failure(409, 'not-merged');
  await act(async () => { buttonNamed(tr()('git.deleteBranch'))!.click(); });
  await act(async () => { await confirmState.value!.onYes(); });
  await act(async () => { await settle(); });
  assert.equal(toast.value?.text, 'Esta rama tiene trabajo que no está en main: no se borra.');
  assert.ok(buttonNamed(tr()('git.deleteBranch')), 'the branch stays in the list');
});

test('delete branch: the current branch, main and master never offer delete', async () => {
  await show(status({ branch: 'feat/actual' }), [
    { name: 'feat/actual', current: true },
    { name: 'main', current: false },
    { name: 'master', current: false },
  ]);
  await openManual();
  assert.equal(buttonNamed(tr()('git.deleteBranch')), undefined);
  assert.equal(box.querySelector('select[aria-label="' + tr()('git.deleteBranchPick') + '"]'), null);
  await show(status({ branch: 'feat/actual' }), [{ name: 'feat/actual', current: true }, { name: 'otra', current: false }]);
  await openManual();
  const pick = box.querySelector<HTMLSelectElement>('select[aria-label="' + tr()('git.deleteBranchPick') + '"]');
  assert.deepEqual([...pick!.options].map((o) => o.value), ['otra'], 'main and master are never offered either');
});

test('open a PR link: shown when the server gives the URL, in a new tab; absent when it gives null', async () => {
  await show(status({ branch: 'feat/x', upstream: 'origin/feat/x', prUrl: 'https://github.com/acme/app/compare/feat/x?expand=1' }));
  const link = [...box.querySelectorAll<HTMLAnchorElement>('a')].find((a) => text(a) === tr()('git.openPr'));
  assert.ok(link, 'the link is there');
  assert.equal(link.href, 'https://github.com/acme/app/compare/feat/x?expand=1');
  assert.equal(link.target, '_blank');
  assert.equal(link.rel, 'noopener noreferrer');
  await show(status({ branch: 'feat/x', upstream: 'origin/feat/x', prUrl: null }));
  assert.equal([...box.querySelectorAll('a')].some((a) => text(a) === tr()('git.openPr')), false, 'no link without a URL');
});
