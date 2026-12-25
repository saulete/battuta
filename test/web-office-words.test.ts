import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, settle, stateOf, summaryOf, text } from './web-dom.ts';

/**
 * Oficina sin lo de programar: each technical text appears only with its module on, and the words
 * that protect data stay in plain language.
 */
const { appState } = await import('../web/src/store.ts');
const { officeKey } = await import('../web/src/modules.ts');
const core = ['sessions', 'yourTurn', 'projects', 'files', 'search', 'outside', 'remoteControl', 'models', 'usage', 'notifications', 'trash', 'settings'];
const technical = ['terminal', 'vcs', 'worktrees'];
const office = { profile: 'office' as const, start: 'office' as const, on: core, ask: false };
const dev = { profile: 'development' as const, start: 'development' as const, on: [...core, ...technical], ask: false };
const use = (modules: typeof office | typeof dev) => { appState.value = stateOf({ lang: 'es', modules }); };

test('Cerrar and the inactive archive lose their worktree sentence without Worktrees', async () => {
  const { closeConfirmBodyKey } = await import('../web/src/components/SessionActions.tsx');
  const { inactiveExplainKey } = await import('../web/src/components/InactiveArchive.tsx');
  const main = { cwd: '/w/demo', projectPath: '/w/demo' };
  const copy = { cwd: '/w/demo/.battuta-worktrees/idea', projectPath: '/w/demo' };
  use(dev);
  assert.equal(closeConfirmBodyKey(copy), 'life.confirmCloseBodyLong');
  assert.equal(inactiveExplainKey(false), 'inactive.sessionsExplain');
  use(office);
  assert.equal(closeConfirmBodyKey(main), 'life.confirmCloseBodyLongOffice');
  assert.equal(closeConfirmBodyKey(copy), 'life.confirmCloseBodyLongOfficeCopy', 'a worktree it already has is still said, in plain words');
  assert.equal(inactiveExplainKey(false), 'inactive.sessionsExplainOffice');
  assert.equal(inactiveExplainKey(true), 'inactive.daughtersExplainOffice');
});

test('a routine draft says the project folder, not main, without Worktrees', async () => {
  const { whereLabelKey } = await import('../web/src/screens/automate-vista.tsx');
  use(dev);
  assert.equal(whereLabelKey('main'), 'routines.whereMain');
  use(office);
  assert.equal(whereLabelKey('main'), 'routines.whereFolder');
});

test('an empty folder offers no Terminal in Oficina, and Historial says no git in plain words', async () => {
  const { folderEmptyHintKey } = await import('../web/src/panels/files/FilesTree.tsx');
  const { noGitKey } = await import('../web/src/panels/HistoryPanel.tsx');
  use(dev);
  assert.equal(folderEmptyHintKey(), 'files.folderEmptyHint');
  use(office);
  assert.equal(folderEmptyHintKey(), 'files.folderEmptyHintOffice');
  assert.equal(noGitKey('mac-tools'), 'history.noGit', 'the xcode-select line waits for Control de versiones');
});

test('Actividad stays in Oficina on a helper whose permission its coordinator answered, and only there', async () => {
  const { Team } = await import('../src/core/team/index.ts');
  const { defaultSettings } = await import('../src/core/prefs.ts');
  const { tempDir } = await import('./helpers.ts');
  const { sessionWorkTabs } = await import('../web/src/screens/session-pane/work-tabs.tsx');
  const { team: teamView } = await import('../web/src/team.ts');
  const ask = { id: 'a1', ask: 'permission', toolName: 'Write', input: {}, acceptEdits: false, createdAt: 1, toolCall: { kind: 'edit', title: 'informes/hoy.md' } };
  // A coordinator in bypass, a helper whose permission it answers and another helper it never touched.
  const boss = summaryOf({ id: 'boss', name: 'boss', lastTurnAt: 1, state: 'idle', permissionMode: 'bypassPermissions' });
  const helper = summaryOf({ id: 'hija', name: 'hija', parentId: 'boss', origin: 'child', lastTurnAt: 1, state: 'requires_action', asks: [ask] as never });
  const quiet = summaryOf({ id: 'otra', name: 'otra', parentId: 'boss', origin: 'child', lastTurnAt: 1, state: 'idle' });
  const all = [boss, helper, quiet];
  const { dir, cleanup } = await tempDir();
  const team = new Team(`${dir}/team.json`, {
    settings: defaultSettings(), save: async () => {}, sessions: () => all, session: (id) => all.find((x) => x.id === id) ?? null,
    launch: async () => 'x', note: () => {}, text: (key) => key, send: async () => {}, cap: { spend: () => true, refund: () => {} },
    answer: async () => ({ ruleId: 'rule-1' }), attributeRule: async () => {}, interrupt: async () => {}, close: async () => {}, archive: async () => {},
  });
  try {
    await team.load();
    await team.setEnabled('boss', true);
    await team.answer('boss', 'hija', 'a1', { kind: 'permission', decision: 'always' });
    teamView.value = team.view();
    const tabs = (s: typeof boss) => sessionWorkTabs(s, { gitRepo: null, gitChanged: 0, delivCount: 0, hasHistory: null }).map((x) => x.id);
    use(office);
    assert.equal(tabs(helper).includes('activity'), true, 'the helper keeps the record of what was answered for it');
    assert.equal(tabs(boss).includes('activity'), false, 'having helpers is not having events: the record is on the helper');
    assert.equal(tabs(quiet).includes('activity'), false, 'a helper nobody answered for has nothing of the team');
    use(dev);
    assert.equal(tabs(boss).includes('activity'), true, 'the tools show it either way');
  } finally { await team.flush(); await cleanup(); }
});

test('Trazas shows in Oficina only when it is on; and Coordinación lives in Avanzado', async () => {
  const { isShown, SECTIONS, tracingEnabled } = await import('../web/src/screens/settings-sections.ts');
  const tracing = SECTIONS.find((s) => s.id === 'tracing')!;
  use(office);
  tracingEnabled.value = false;
  assert.equal(isShown(tracing), false);
  tracingEnabled.value = true;
  assert.equal(isShown(tracing), true, 'on, it is seen');
  use(dev);
  assert.equal(isShown(tracing), true, 'the tools show it either way');
  const coordination = SECTIONS.find((s) => s.id === 'coordination')!;
  assert.equal(coordination.page, 'advanced');
});

test('Ultracode is offered with the developer tools, and without them only while it is on', async () => {
  const { render, h } = await import('preact');
  const { act } = await import('preact/test-utils');
  const { EffortPicker } = await import('../web/src/components/ModelPicker.tsx');
  const { t } = await import('../web/src/store.ts');
  const choice = { ref: 'claude/opus', label: 'Opus', provider: 'claude', efforts: ['low', 'high'], effortsKnown: true, auto: false, ultracode: true, isDefault: false };
  const box = document.createElement('div');
  document.body.append(box);
  const offered = async (ultracode: boolean) => {
    await act(async () => { render(h(EffortPicker, { choice, effort: null, onEffort: () => {}, ultracode, onUltracode: () => {}, assistant: 'claude-code' }), box); });
    return !!box.querySelector(`[aria-label="${t.value('effortPicker.ultracode')}"]`);
  };
  use(office);
  assert.equal(await offered(false), false, 'off, a developer word is not offered');
  assert.equal(await offered(true), true, 'on, it stays in sight to be turned off');
  use(dev);
  assert.equal(await offered(false), true);
  render(null, box);
  box.remove();
});

test('the commit author, Clonar and the worktree in Permisos wait for their module', async () => {
  const { showsGitAuthor } = await import('../web/src/screens/SettingsServer.tsx');
  const { showsCloneDir } = await import('../web/src/screens/settings-data.tsx');
  const { permissionsIntroKey } = await import('../web/src/screens/SettingsPermissions.tsx');
  use(dev);
  assert.equal(showsGitAuthor(), true);
  assert.equal(showsCloneDir(), true);
  assert.equal(permissionsIntroKey(), 'settings.permissionsIntro');
  use(office);
  assert.equal(showsGitAuthor(), false);
  assert.equal(showsCloneDir(), false);
  assert.equal(permissionsIntroKey(), 'settings.permissionsIntroOffice');
});

test('Estado folds Python and the keys only while they ask nothing: «Descargar» and the variables-only keys stay in sight', async () => {
  const server = fakeServer();
  const { render, h } = await import('preact');
  const { act } = await import('preact/test-utils');
  const { PythonStatus } = await import('../web/src/screens/StatusPython.tsx');
  const { techLine } = await import('../web/src/status-lines.ts');
  const { t } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es', modules: { ...office, on: [...office.on, 'routines'] } });
  const box = document.createElement('div');
  document.body.append(box);
  const show = async (state: 'absent' | 'ready', steps?: { coverage: 'full' | 'partial' | 'none'; install?: 'bubblewrap' }) => {
    server.routes['GET /api/routines/python'] = { state, version: '3.12.8', ...(steps ? { steps } : {}) };
    render(null, box);
    await act(async () => { render(h(PythonStatus, {}), box); });
    await settle();
  };
  await show('absent');
  assert.ok(button(box, t.value('status.python.download')), '«Descargar» is in sight');
  assert.equal(box.querySelector('[aria-expanded]'), null, 'what asks to act has no fold');
  await show('ready');
  const fold = box.querySelector<HTMLButtonElement>('.ds-sheet-fold')!;
  assert.equal(fold.getAttribute('aria-expanded'), 'false', 'ready, it is folded under its name');
  assert.equal(text(fold), t.value('status.python.title'));
  await show('ready', { coverage: 'none', install: 'bubblewrap' });
  assert.equal(box.querySelector('[aria-expanded]'), null, 'an enclosure that does not cover the steps is not folded');
  const notice = box.querySelector<HTMLElement>('[role="note"]');
  assert.ok(notice && !notice.closest('[hidden]'), 'its notice is in sight');
  assert.ok(text(notice).includes(t.value('flows.enclosure.unenclosed')));
  render(null, box);
  box.remove();
  assert.equal(techLine({ key: 'secrets', tone: 'off' }), false, 'BATTUTA_SECRETS=env says what to do: not folded');
  assert.equal(techLine({ key: 'secrets', tone: 'ok' }), true);
  assert.equal(techLine({ key: 'data', tone: 'ok' }), true);
  assert.equal(techLine({ key: 'node', tone: 'warn' }), false);
});

/** The texts that named the IDE after the first pass, each with its Office twin. */
const REST = [
  ['life.alsoOutside', 'life.alsoOutsideOffice'], ['life.confirmDeleteBodyLong', 'life.confirmDeleteBodyLongOffice'],
  ['outside.confirmDeleteBody', 'outside.confirmDeleteBodyOffice'], ['outside.confirmStopBody', 'outside.confirmStopBodyOffice'],
  ['sessions.list.askDeleteBody', 'sessions.list.askDeleteBodyOffice'], ['projects.outsideSub', 'projects.outsideSubOffice'],
  ['notify.outside', 'notify.outsideOffice'], ['settings.notifyWhat', 'settings.notifyWhatOffice'],
  ['settings.claudeCodeOffAlways', 'settings.claudeCodeOffAlwaysOffice'], ['usage.outside', 'usage.outsideOffice'],
  ['deliverables.error.released', 'deliverables.error.releasedOffice'],
] as const;

test('without the developer tools the IDE is «tu editor», in both languages, in every state of an outside session', async () => {
  const { outsideWord } = await import('../web/src/session-column.ts');
  const { capOffReason } = await import('../web/src/coordinator-cap.ts');
  const { outsideLook, originKey } = await import('../web/src/outside-look.ts');
  const { handOffEntry } = await import('../web/src/session-handoff.ts');
  const { t } = await import('../web/src/store.ts');
  const handed = summaryOf({ id: 'h1', handOff: 'ide' });
  for (const lang of ['es', 'en'] as const) {
    for (const [modules, ide] of [[office, false], [dev, true]] as const) {
      appState.value = stateOf({ lang, modules });
      const said: string[] = [];
      for (const live of [null, 'idle', 'busy', 'waiting']) {
        const look = outsideLook(t.value, 'claude-vscode', live, '/w/demo');
        said.push(look.chip, look.where ?? '', look.banner, look.readOnly, look.placeholder);
      }
      said.push(String(handOffEntry(handed).label), t.value(officeKey('card.kind.ide', 'card.kind.ideOffice')), t.value(officeKey('outside.askedInIde', 'outside.askedInIdeOffice')));
      said.push(t.value(originKey('claude-vscode')), t.value(officeKey('card.ideFoot', 'card.ideFootOffice')), t.value(officeKey('outside.confirmFollowBody', 'outside.confirmFollowBodyOffice')),
        t.value(officeKey('outside.waitingReason', 'outside.waitingReasonOffice')), t.value(officeKey('outside.closedFromIde', 'outside.closedFromIdeOffice')), t.value(officeKey('outside.closeOutside', 'outside.closeOutsideOffice')));
      // The rest: its rows, the also-outside strip and «Seguir», the delete and stop bodies,
      // notifications, Settings, Uso and Entregables.
      for (const status of ['waiting', 'busy', 'idle'] as const) said.push(t.value(outsideWord({ status, entrypoint: 'claude-vscode' })));
      said.push(t.value(capOffReason({ state: 'idle', alsoOutside: true })!));
      for (const [key, twin] of REST) said.push(t.value(officeKey(key, twin), { tokens: '1', n: 1 }));
      const words = said.join(' | ');
      assert.equal(/\bIDE\b/.test(words), ide, `${lang}, ${modules.profile}: ${words}`);
      if (!ide) assert.ok(words.includes(lang === 'es' ? 'tu editor' : 'your editor'), `${lang}: said in the person's words`);
    }
  }
});

test('the system notification of an outside session follows the same rule on the server', async () => {
  const { technicalIn } = await import('../src/shared/modules.ts');
  assert.equal(technicalIn((id) => office.on.includes(id)), false, 'Oficina: «tu editor»');
  assert.equal(technicalIn((id) => dev.on.includes(id)), true);
  assert.equal(technicalIn((id) => id === 'terminal'), true, 'one development module is enough');
});
