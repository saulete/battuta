import type { Key } from '../../../src/shared/i18n/t.ts';
import { signal } from '@preact/signals';
import { appState, route, routeId } from '../store.ts';
import { isOn, technicalOn } from '../modules.ts';

/**
 * Trazas in Oficina: its section waits until tracing is on. Read once by Ajustes; while Trazas is the
 * section open it stays, so turning it off there does not take the page away.
 */
export const tracingEnabled = signal(false);

/**
 * Ajustes' sections, in one place: the desk's menu, the phone's picker, «Avanzado» and the address
 * read it. The menu has few entries, each one page with its sections one after another; everything
 * else is a page of its own inside «Avanzado», by theme. Every section keeps its address wherever it
 * is, so an old link opens the same content.
 */

/** A section, by the id the address names (`#/settings/<id>`). */
export type Section =
  // On the menu's pages.
  | 'providers' | 'models' | 'providerKeys' | 'mail' | 'connectors' | 'appearance' | 'notifications' | 'devTools'
  | 'permissions' | 'trust' | 'backup' | 'trash' | 'server' | 'about' | 'firstSteps' | 'demo'
  // «Avanzado» itself and what is inside.
  | 'advanced'
  | 'modules' | 'appearanceMore' | 'shortcuts'
  | 'levels' | 'modelsMore' | 'providersMore' | 'coordination'
  | 'mailRules' | 'mailTags' | 'mailFilters' | 'mailLimits'
  | 'permissionsMore' | 'network'
  | 'history' | 'backupMore' | 'cleanup' | 'folders' | 'connectedFolders' | 'tracing';

/** An entry of the menu: one page. Its id is internal and never an address. */
export type SettingsPage = 'assistant' | 'mail' | 'connectors' | 'general' | 'permissions' | 'data' | 'server' | 'advanced' | 'about';

/** The menu's entries, in its order. */
export const PAGES: readonly { id: SettingsPage; label: Key }[] = [
  { id: 'assistant', label: 'settings.pages.assistant' },
  { id: 'mail', label: 'settingsMail.section' },
  { id: 'connectors', label: 'settings.connectors' },
  { id: 'general', label: 'settings.pages.general' },
  { id: 'permissions', label: 'settings.permissions' },
  { id: 'data', label: 'settings.pages.data' },
  { id: 'server', label: 'settings.server' },
  { id: 'advanced', label: 'settings.advanced' },
  { id: 'about', label: 'settings.about' },
];

/** What «Avanzado» groups its sections by, in its order: Módulos first, the one most looked for. */
export type Theme = 'general' | 'assistant' | 'mail' | 'connectors' | 'permissions' | 'data';
export const THEMES: readonly Theme[] = ['general', 'assistant', 'mail', 'connectors', 'permissions', 'data'];

export interface SectionEntry {
  id: Section;
  /** Its text as a title and in the menu, from the language files. */
  label: Key;
  page: SettingsPage;
  /** Inside «Avanzado»: its group there, and the line that says what it holds. */
  theme?: Theme;
  hint?: Key;
  /** Offered only with this module on (spec 7). */
  module?: 'worktrees' | 'history' | 'connectedFolders' | 'connectors' | 'mail';
  /** Offered only where Battuta runs on a server (spec 6, the server phase). */
  server?: true;
  /** Its content says its own title: the page paints none over it. */
  ownTitle?: true;
}

/** Every section, page by page and in the order each page shows them. */
export const SECTIONS: readonly SectionEntry[] = [
  { id: 'providers', label: 'settings.assistantsTitle', page: 'assistant' },
  { id: 'models', label: 'settings.modelsTitle', page: 'assistant' },
  { id: 'providerKeys', label: 'settings.providersList', page: 'assistant' },
  { id: 'mail', label: 'settingsMail.section', page: 'mail', module: 'mail', ownTitle: true },
  { id: 'connectors', label: 'settings.connectors', page: 'connectors', module: 'connectors', ownTitle: true },
  { id: 'appearance', label: 'settings.appearance', page: 'general' },
  { id: 'notifications', label: 'settings.notifications', page: 'general' },
  { id: 'devTools', label: 'settings.devTools', page: 'general' },
  { id: 'permissions', label: 'settings.permissions', page: 'permissions', ownTitle: true },
  { id: 'trust', label: 'folderTrust.settingsTitle', page: 'permissions' },
  { id: 'backup', label: 'settings.backup', page: 'data' },
  { id: 'trash', label: 'settings.trash', page: 'data' },
  { id: 'server', label: 'settings.server', page: 'server', server: true, ownTitle: true },
  { id: 'advanced', label: 'settings.advanced', page: 'advanced', ownTitle: true },
  { id: 'modules', label: 'settings.modulesAndApps', page: 'advanced', theme: 'general', hint: 'settings.inside.modules' },
  { id: 'appearanceMore', label: 'settings.appearanceMore', page: 'advanced', theme: 'general', hint: 'settings.inside.appearanceMore' },
  { id: 'shortcuts', label: 'shortcuts.title', page: 'advanced', theme: 'general', hint: 'settings.inside.shortcuts' },
  { id: 'levels', label: 'settings.levels', page: 'advanced', theme: 'assistant', hint: 'settings.inside.levels' },
  { id: 'modelsMore', label: 'settings.modelsMore', page: 'advanced', theme: 'assistant', hint: 'settings.inside.modelsMore' },
  { id: 'providersMore', label: 'settings.providersMore', page: 'advanced', theme: 'assistant', hint: 'settings.inside.providersMore' },
  { id: 'coordination', label: 'settings.coordination', page: 'advanced', theme: 'assistant', hint: 'settings.inside.coordination' },
  { id: 'mailRules', label: 'settings.mailRules', page: 'advanced', theme: 'mail', hint: 'settings.inside.mailRules', module: 'mail' },
  { id: 'mailTags', label: 'settings.mailTags', page: 'advanced', theme: 'mail', hint: 'settings.inside.mailTags', module: 'mail' },
  { id: 'mailFilters', label: 'settings.mailFilters', page: 'advanced', theme: 'mail', hint: 'settings.inside.mailFilters', module: 'mail' },
  { id: 'mailLimits', label: 'settings.mailLimits', page: 'advanced', theme: 'mail', hint: 'settings.inside.mailLimits', module: 'mail' },
  { id: 'network', label: 'settings.network', page: 'advanced', theme: 'connectors', hint: 'settings.inside.network' },
  { id: 'permissionsMore', label: 'settings.permissionsMore', page: 'advanced', theme: 'permissions', hint: 'settings.inside.permissionsMore' },
  { id: 'backupMore', label: 'settings.backupMore', page: 'advanced', theme: 'data', hint: 'settings.inside.backupMore' },
  { id: 'history', label: 'settings.history', page: 'advanced', theme: 'data', hint: 'settings.inside.history', module: 'history' },
  { id: 'folders', label: 'settings.folders', page: 'advanced', theme: 'data', hint: 'settings.inside.folders' },
  { id: 'connectedFolders', label: 'settings.connectedFolders', page: 'advanced', theme: 'data', hint: 'settings.inside.connectedFolders', module: 'connectedFolders' },
  { id: 'cleanup', label: 'worktree.cleanup', page: 'advanced', theme: 'data', hint: 'settings.inside.cleanup', module: 'worktrees' },
  { id: 'tracing', label: 'settings.tracing', page: 'advanced', theme: 'data', hint: 'settings.inside.tracing' },
  { id: 'about', label: 'settings.about', page: 'about', ownTitle: true },
  { id: 'firstSteps', label: 'firstSteps.name', page: 'about' },
  { id: 'demo', label: 'settings.demo', page: 'about', ownTitle: true },
];

/** Where Ajustes opens, for everyone and in every profile: the assistants, the section most used. */
export const ENTRY_SECTION: Section = 'providers';

/** Old links (#/settings/general) land where that content went. */
const ALIAS: Record<string, Section> = { general: 'appearance' };

/** A section is offered when its module is on and, for Servidor, Battuta runs on a server. */
export const isShown = (entry: SectionEntry): boolean => (!entry.module || isOn(entry.module)) && (!entry.server || !!appState.value?.capabilities?.server)
  && (entry.id !== 'tracing' || technicalOn() || tracingEnabled.value || (route.value === 'settings' && routeId.value === 'tracing'));

export const sectionEntry = (id: Section): SectionEntry => SECTIONS.find((s) => s.id === id)!;

/** A page's sections that are on offer now, in its order. */
export const pageSections = (page: SettingsPage): SectionEntry[] => SECTIONS.filter((s) => s.page === page && isShown(s));

/** The menu's entries on offer now: one with nothing to show is not a place. */
export const visiblePages = (): { id: SettingsPage; label: Key }[] => PAGES.filter(({ id }) => pageSections(id).length > 0);

/** Where a menu entry opens: its first section. */
export const pageEntry = (page: SettingsPage): Section => pageSections(page)[0]?.id ?? ENTRY_SECTION;

/** The advanced sections of a theme on offer now. */
export const themeSections = (theme: Theme): SectionEntry[] => SECTIONS.filter((s) => s.theme === theme && isShown(s));

/** A theme's name: its page's in the menu, whether that page is on offer or not. */
export const themeLabel = (theme: Theme): Key => PAGES.find((p) => p.id === theme)!.label;

/**
 * The section an address names. One that is off by its module opens «Avanzado» when it lives there,
 * where its place would be; any other, or an unknown address, opens the entry section. The old link
 * to `general` lands on Apariencia, where that content went.
 */
export const sectionFor = (id: string): Section => {
  const named = SECTIONS.find((s) => s.id === id);
  if (named) return isShown(named) ? named.id : named.page === 'advanced' ? 'advanced' : ENTRY_SECTION;
  const alias = ALIAS[id];
  return alias ? sectionFor(alias) : ENTRY_SECTION;
};
