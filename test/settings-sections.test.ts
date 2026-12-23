import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES, type ProfileId } from '../src/shared/modules.ts';
import { dictionaries, type Key } from '../src/shared/i18n/t.ts';

/**
 * Ajustes' registry: one list of sections for the desk's menu and the phone's picker, with each
 * section's text, its group and what hides it. The list follows the menu's groups and each group's
 * tabs; the addresses still name sections, never groups.
 */

fakeServer(EMPTY_STATE_ROUTES);
const { appState } = await import('../web/src/store.ts');
const {
  SECTION_GROUPS, SECTIONS, ENTRY_SECTION, groupEntry, groupLabel, groupSections, isShown, sectionFor, sectionGroup, visibleGroups,
} = await import('../web/src/screens/settings-sections.ts');
type SectionGroup = (typeof SECTION_GROUPS)[number];

/** The sections' ids, in the menu's groups and then each group's tabs' order. */
const ORDER: string[] = [
  'models', 'levels', 'providers', 'coordination',
  'appearance', 'notifications', 'shortcuts', 'modules', 'network',
  'permissions', 'trust',
  'folders', 'connectedFolders',
  'trash', 'history', 'backup', 'tracing', 'cleanup',
  'mail', 'connectors', 'server', 'about', 'firstSteps', 'demo',
];
/** The group decided for each section: moving one to another group has to be a decision, not a slip. */
const GROUP_OF: Record<string, string> = {
  models: 'ai', levels: 'ai', providers: 'ai', coordination: 'ai',
  appearance: 'general', notifications: 'general', shortcuts: 'general', modules: 'general', network: 'general',
  permissions: 'security', trust: 'security',
  folders: 'folders', connectedFolders: 'folders',
  trash: 'data', history: 'data', backup: 'data', tracing: 'data', cleanup: 'data',
  mail: 'mail', connectors: 'connectors', server: 'server', about: 'about', firstSteps: 'about', demo: 'about',
};
/** Each group's tabs, in their order, with every module on and a server. */
const TABS_OF: Record<string, string[]> = {
  ai: ['models', 'levels', 'providers', 'coordination'],
  general: ['appearance', 'notifications', 'shortcuts', 'modules', 'network'],
  security: ['permissions', 'trust'],
  folders: ['folders'],
  data: ['trash', 'history', 'backup', 'tracing', 'cleanup'],
  mail: ['mail'], connectors: ['connectors'], server: ['server'], about: ['about', 'firstSteps', 'demo'],
};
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
const visible = (): string[] => SECTIONS.filter(isShown).map((s) => s.id);
const groups = (): SectionGroup[] => visibleGroups().map((g) => g.id);
const groupIds = (group: SectionGroup): string[] => groupSections(group).map((s) => s.id);
const inLanguage = (key: Key, lang: 'es' | 'en'): unknown => key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], dictionaries[lang]);

test('each section keeps its id and its group, in the menu\'s groups and each group\'s tabs', () => {
  assert.deepEqual(ids, ORDER, 'the menu follows the groups and their tabs');
  assert.equal(new Set(ids).size, ids.length, 'no id is written twice');
  assert.deepEqual(Object.keys(GROUP_OF).sort(), [...ids].sort(), 'every section has a decided group');
  for (const section of SECTIONS) {
    assert.ok(SECTION_GROUPS.includes(section.group), `${section.id} is in a group that exists`);
    assert.equal(section.group, GROUP_OF[section.id], `${section.id} is in its decided group`);
    assert.equal(sectionGroup(section.id), section.group);
    for (const lang of ['es', 'en'] as const) assert.equal(typeof inLanguage(section.label, lang), 'string', `${section.id}'s text in ${lang}`);
  }
  for (const group of SECTION_GROUPS) {
    assert.ok(SECTIONS.some((s) => s.group === group), `${group} has a section`);
    for (const lang of ['es', 'en'] as const) assert.equal(typeof inLanguage(groupLabel(group), lang), 'string', `${group}'s name in ${lang}`);
  }
  // A group named after its (first) section reuses that section's text: no second copy to drift.
  for (const group of ['mail', 'connectors', 'server', 'about'] as const) assert.equal(groupLabel(group), SECTIONS.find((s) => s.id === group)!.label);
  // Proyecto de ejemplo is in Acerca de, after it; no other section moved.
  assert.equal(sectionGroup('demo'), 'about');
});

test('Ajustes opens on Asistentes y proveedores for everyone, in both profiles and without a known section', () => {
  assert.equal(ENTRY_SECTION, 'providers', 'the entry section');
  assert.equal(sectionGroup(ENTRY_SECTION), 'ai', 'in the IA group, whose tabs keep their order');
  for (const profile of ['development', 'office'] as const) {
    withState({ profile });
    assert.equal(sectionFor(''), 'providers', `${profile}: Ajustes with no section`);
    assert.equal(sectionFor('nope'), 'providers', `${profile}: an unknown address`);
    assert.equal(groupEntry('ai'), 'providers', `${profile}: the IA group opens where Ajustes does`);
    assert.deepEqual(groupIds('ai').slice(0, 3), ['models', 'levels', 'providers'], `${profile}: the tabs keep their order`);
  }
});

test('the menu lists one entry per group with something to show, in its order', () => {
  withState({ server: true });
  assert.deepEqual(groups(), SECTION_GROUPS, 'every group has a section');
  for (const group of SECTION_GROUPS) {
    assert.deepEqual(groupIds(group), TABS_OF[group], `${group}'s tabs`);
    assert.equal(groupEntry(group), group === 'ai' ? ENTRY_SECTION : TABS_OF[group]![0], `${group} opens on its first tab, IA on the entry section`);
  }

  // Carpetas conectadas is off in both profiles; turned on, its tab sits between the other two.
  withState({ server: true, on: [...onOf('development'), 'connectedFolders'] });
  assert.deepEqual(groupIds('folders'), ['folders', 'connectedFolders']);

  // Without development tools: Limpieza goes, and Trazas waits until it is on, so Datos keeps three
  // tabs; Carpetas keeps one, and Acerca de keeps its three.
  withState({ profile: 'office' });
  assert.deepEqual(groupIds('data'), ['trash', 'history', 'backup']);
  assert.deepEqual(groupIds('folders'), ['folders']);
  assert.deepEqual(groupIds('about'), ['about', 'firstSteps', 'demo']);

  // Conectores off, without a server: those two groups have nothing and are not places; the rest stay.
  withState({ on: onOf('development').filter((id) => id !== 'connectors') });
  assert.deepEqual(groups(), SECTION_GROUPS.filter((g) => g !== 'connectors' && g !== 'server'));
  assert.equal(groupEntry('connectors'), ENTRY_SECTION);

  // A group with one visible section still is a place (Correo), and paints no bar.
  assert.deepEqual(groups().includes('mail'), true);
});

test('a group is no address: only a section is a destination, and old links still land where they went', () => {
  withState({ server: true });
  // A group whose id is not a section's opens the entry section, never itself.
  for (const group of SECTION_GROUPS) {
    if (ids.includes(group)) continue;
    assert.notEqual(sectionFor(group), group, `${group} is not a route`);
    assert.ok(ids.includes(sectionFor(group)), `${group} opens a section`);
  }
  assert.equal(sectionFor('security'), ENTRY_SECTION);
  assert.equal(sectionFor('data'), ENTRY_SECTION);
  // «general» is the old address of Apariencia, and it still lands there, not on a group page.
  assert.equal(sectionFor('general'), 'appearance', 'the old link to Apariencia');
  // Every section on offer opens from its own address, on its own tab of its group.
  for (const entry of SECTIONS.filter(isShown)) {
    assert.equal(sectionFor(entry.id), entry.id, `#/settings/${entry.id}`);
    assert.ok(groupIds(sectionGroup(entry.id)).includes(entry.id), `${entry.id} is one of its group's tabs`);
  }
  assert.equal(sectionFor('nope'), ENTRY_SECTION, 'an unknown address opens Asistentes y proveedores');
});

test('a section hidden by its module opens the first visible tab of its group; a hidden group opens the entry section', () => {
  // Con herramientas de desarrollo, no servidor: Carpetas conectadas off, Servidor not there.
  withState({ server: false });
  assert.deepEqual(visible(), ORDER.filter((id) => id !== 'server' && id !== 'connectedFolders'), 'the dev profile, without a server');
  assert.equal(sectionFor('connectedFolders'), 'folders', 'its group is still there: Carpetas');
  assert.equal(sectionFor('server'), ENTRY_SECTION, 'Servidor has nothing visible');

  // Sin herramientas de desarrollo: Worktrees off, so Limpieza goes; Historial stays in both profiles.
  withState({ profile: 'office' });
  const office = visible();
  assert.ok(!office.includes('cleanup'), 'Limpieza needs Worktrees');
  assert.ok(office.includes('history'), 'Historial is in both profiles');
  assert.ok(office.includes('trash') && office.includes('backup'), 'Datos keeps its other sections');
  assert.equal(sectionFor('cleanup'), 'trash', 'Limpieza lands on the first tab of Datos');

  // On a server, Servidor is offered like any other.
  withState({ server: true });
  assert.ok(visible().includes('server'));
  assert.equal(sectionFor('server'), 'server');

  // Módulos off: Correo and Conectores hide their whole group; Historial goes and leaves Datos with its other tabs.
  withState({ on: onOf('development').filter((id) => !['mail', 'connectors', 'history'].includes(id)) });
  const withoutModules = visible();
  for (const id of ['mail', 'connectors', 'history']) assert.ok(!withoutModules.includes(id), `${id} off is not offered`);
  assert.equal(sectionFor('mail'), ENTRY_SECTION, 'a hidden group opens the entry section');
  assert.equal(sectionFor('connectors'), ENTRY_SECTION, 'a hidden group opens the entry section');
  assert.equal(sectionFor('history'), 'trash', 'its group is still there: Datos');
  assert.deepEqual(groupIds('data'), ['trash', 'backup', 'tracing', 'cleanup'], 'Datos without Historial');

  // A module that is on is shown through isShown, the one rule the menu and the picker read.
  withState({ on: onOf('development').filter((id) => id !== 'connectors') });
  assert.equal(isShown(SECTIONS.find((s) => s.id === 'connectors')!), false);
  assert.equal(isShown(SECTIONS.find((s) => s.id === 'mail')!), true);
});
