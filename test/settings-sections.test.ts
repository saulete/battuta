import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES, type ProfileId } from '../src/shared/modules.ts';
import { dictionaries, type Key } from '../src/shared/i18n/t.ts';

/**
 * Ajustes' registry: one list of sections for the desk's menu, the phone's picker and «Avanzado», with
 * each section's text, its page and what hides it. The addresses name sections, never pages.
 */

fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const { PAGES, SECTIONS, ENTRY_SECTION, THEMES, isShown, pageEntry, pageSections, sectionFor, themeLabel, themeSections, visiblePages } = await import('../web/src/screens/settings-sections.ts');

/** The page decided for each section: moving one to another has to be a decision, not a slip. */
const ON_PAGE: Record<string, string[]> = {
  assistant: ['providers', 'models', 'providerKeys'],
  mail: ['mail'], connectors: ['connectors'],
  general: ['appearance', 'notifications', 'devTools'],
  permissions: ['permissions', 'trust'],
  data: ['backup', 'trash'],
  server: ['server'],
  about: ['about', 'firstSteps', 'demo'],
};
const IN_ADVANCED: Record<string, string[]> = {
  general: ['modules', 'appearanceMore', 'shortcuts'],
  assistant: ['levels', 'modelsMore', 'providersMore', 'coordination'],
  mail: ['mailRules', 'mailTags', 'mailFilters', 'mailLimits'],
  connectors: ['network'],
  permissions: ['permissionsMore'],
  data: ['backupMore', 'history', 'folders', 'connectedFolders', 'cleanup', 'tracing'],
};
/** The addresses of before the short menu: every one keeps its section. */
const OLD = ['models', 'levels', 'providers', 'coordination', 'appearance', 'notifications', 'shortcuts', 'modules', 'network', 'permissions', 'trust', 'folders', 'connectedFolders', 'trash', 'history', 'backup', 'tracing', 'cleanup', 'mail', 'connectors', 'server', 'about', 'firstSteps', 'demo'];

const ids: string[] = SECTIONS.map((s) => s.id);
/** A profile's own modules on, as Módulos would save them. */
const onOf = (profile: ProfileId): string[] => MODULES.filter((m) => !m.hidden && (m.category === 'core' || m.profiles[profile])).map((m) => m.id);
const withState = (opts: { profile?: ProfileId; on?: string[]; server?: boolean } = {}): void => {
  const profile = opts.profile ?? 'development';
  appState.value = stateOf({
    lang: 'es',
    modules: { profile, start: profile, on: opts.on ?? onOf(profile), ask: false },
    capabilities: { openLocal: true, server: opts.server ?? false },
  });
};
const all = (): string[] => [...onOf('development'), 'connectedFolders'];
const pages = (): string[] => visiblePages().map((p) => p.id);
const inLanguage = (key: Key, lang: 'es' | 'en'): unknown => key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], dictionaries[lang]);

test('each section has its place and its texts in both languages', () => {
  withState({ server: true, on: all() });
  assert.equal(new Set(ids).size, ids.length, 'no id is written twice');
  for (const [page, list] of Object.entries(ON_PAGE)) assert.deepEqual(pageSections(page as never).map((s) => s.id), list, page);
  for (const theme of THEMES) assert.deepEqual(themeSections(theme).map((s) => s.id), IN_ADVANCED[theme], `Avanzado › ${theme}`);
  assert.deepEqual([...Object.values(ON_PAGE), ...Object.values(IN_ADVANCED), ['advanced']].flat().sort(), [...ids].sort(), 'every section has a decided place');
  for (const s of SECTIONS) {
    for (const lang of ['es', 'en'] as const) for (const key of [s.label, ...(s.hint ? [s.hint] : [])]) assert.equal(typeof inLanguage(key, lang), 'string', `${s.id}'s text in ${lang}`);
    assert.equal(!!s.theme, s.page === 'advanced' && s.id !== 'advanced', `${s.id}: only what is inside «Avanzado» has a theme`);
    assert.equal(!!s.hint, !!s.theme, `${s.id}: and says what it holds`);
  }
  for (const theme of THEMES) assert.equal(themeLabel(theme), PAGES.find((p) => p.id === theme)!.label, 'a theme is named as its page');
});

test('Ajustes opens on the assistant for everyone, in both profiles and without a known section', () => {
  for (const profile of ['development', 'office'] as const) {
    withState({ profile });
    assert.equal(sectionFor(''), ENTRY_SECTION, `${profile}: Ajustes with no section`);
    assert.equal(sectionFor('nope'), ENTRY_SECTION, `${profile}: an unknown address`);
    assert.equal(pageEntry('assistant'), ENTRY_SECTION);
  }
});

test('the menu lists the pages with something to show, in order', () => {
  withState({ server: true });
  assert.deepEqual(pages(), ['assistant', 'mail', 'connectors', 'general', 'permissions', 'data', 'server', 'advanced', 'about']);
  withState({ on: onOf('development').filter((id) => id !== 'connectors' && id !== 'mail') });
  assert.deepEqual(pages(), ['assistant', 'general', 'permissions', 'data', 'advanced', 'about'], 'a module that is off takes its page');
});

test('every address of before still opens its section, and «general» lands on Apariencia', () => {
  withState({ server: true, on: all() });
  for (const id of OLD) assert.equal(sectionFor(id), id, `#/settings/${id}`);
  for (const s of SECTIONS.filter(isShown)) assert.equal(sectionFor(s.id), s.id, `#/settings/${s.id}`);
  assert.equal(sectionFor('general'), 'appearance');
  assert.equal(sectionFor('data'), ENTRY_SECTION, 'a page is no address');
});

test('a section that is off opens «Avanzado» when its place is there, and the entry when it had a page', () => {
  withState({ server: false });
  assert.equal(sectionFor('connectedFolders'), 'advanced');
  assert.equal(sectionFor('server'), ENTRY_SECTION);
  withState({ profile: 'office' });
  assert.equal(sectionFor('cleanup'), 'advanced', 'Limpieza needs Worktrees');
  assert.equal(sectionFor('history'), 'history', 'Historial is in both profiles');
  withState({ on: onOf('development').filter((id) => !['mail', 'connectors', 'history'].includes(id)) });
  assert.equal(sectionFor('mail'), ENTRY_SECTION);
  assert.equal(sectionFor('connectors'), ENTRY_SECTION);
  for (const id of ['mailRules', 'mailTags', 'mailFilters', 'mailLimits', 'history']) assert.equal(sectionFor(id), 'advanced', id);
  assert.deepEqual(themeSections('mail'), [], 'and «Avanzado» has nothing of Correo');
});
