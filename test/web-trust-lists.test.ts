import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * Ajustes › Proyectos de confianza with the two trusts apart: the folders (Claude Code's settings) and,
 * with Control de versiones on, the repositories (what git runs), each with its own «Volver a
 * preguntar». Made-up data, a fake server.
 */
const LIST = {
  folders: [{ folder: '/w/web', trusted: true, at: Date.UTC(2026, 10, 1), files: ['/w/web/.claude/settings.json'] }],
  repos: [{ repo: '/w/web/.git', folder: '/w/web', trusted: true, at: Date.UTC(2026, 10, 2) }],
  review: [],
};
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/folder-trust/list': LIST, 'POST /api/folder-trust/remove-repo': undefined, 'POST /api/folder-trust/remove': undefined });
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { FolderTrustSection } = await import('../web/src/screens/SettingsTrust.tsx');
const tr = () => t.value;
const box = document.createElement('div');
document.body.append(box);

const draw = async () => {
  await act(async () => { render(null, box); });
  await act(async () => { render(h(FolderTrustSection, {}), box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
};

afterEach(async () => { await act(async () => { render(null, box); }); server.calls.length = 0; });

test('the folders and the repositories, apart, each with its own «Volver a preguntar»', async () => {
  appState.value = stateOf({ lang: 'es' });
  await draw();
  const all = text(box);
  assert.match(all, new RegExp(tr()('folderTrust.settingsFoldersTitle')));
  assert.match(all, new RegExp(tr()('folderTrust.settingsReposTitle')));
  assert.match(all, new RegExp(tr()('folderTrust.settingsRepoTrusted')));
  const rows = [...box.querySelectorAll('.st-row')];
  assert.equal(rows.length, 2);
  const repoRow = rows[1]!;
  await act(async () => { [...repoRow.querySelectorAll('button')].find((b) => text(b) === tr()('folderTrust.settingsRemove'))!.click(); });
  for (let i = 0; i < 2; i++) await act(async () => { await settle(); });
  assert.deepEqual(server.to('POST /api/folder-trust/remove-repo').map((c) => c.body), [{ repo: '/w/web/.git' }]);
  assert.equal(server.to('POST /api/folder-trust/remove').length, 0, 'the folder\'s answer is not touched');
});

test('with Control de versiones off: only the folders, as before', async () => {
  appState.value = stateOf({ lang: 'es', modules: { profile: 'office', on: ['settings', 'projects', 'sessions'] } as never });
  await draw();
  assert.doesNotMatch(text(box), new RegExp(tr()('folderTrust.settingsReposTitle')));
  assert.equal(box.querySelectorAll('.st-row').length, 1);
});
