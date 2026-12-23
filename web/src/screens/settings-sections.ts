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
 * Ajustes' sections, in one place: the desk's menu, the phone's picker and the address read it.
 * The list follows the menu's groups and each group's tabs; a group is a place in the menu, never an
 * address. Primeros pasos and Proyecto de ejemplo sit in Acerca de; no other section moved.
 */

/** A section, by the id the address names (`#/settings/<id>`). */
export type Section =
  | 'models' | 'levels' | 'providers' | 'connectors' | 'permissions' | 'modules' | 'mail'
  | 'coordination' | 'notifications' | 'network' | 'cleanup' | 'trash' | 'history' | 'backup' | 'tracing'
  | 'appearance' | 'shortcuts' | 'folders' | 'connectedFolders' | 'trust'
  | 'server' | 'about' | 'firstSteps' | 'demo';

/**
 * A menu group. Its id is internal and never an address: the address names sections, and several
 * group ids would read as one (`folders`, `mail`, `connectors`, `server`, `about`).
 */
export type SectionGroup = 'ai' | 'general' | 'security' | 'folders' | 'data' | 'mail' | 'connectors' | 'server' | 'about';

/** The groups in the menu's order; IA is the entry group. */
export const SECTION_GROUPS: readonly SectionGroup[] = ['ai', 'general', 'security', 'folders', 'data', 'mail', 'connectors', 'server', 'about'];

export interface SectionEntry {
  id: Section;
  /** Its text in the menu, from the language files. */
  label: Key;
  group: SectionGroup;
  /** Offered only with this module on (spec 7). */
  module?: 'worktrees' | 'history' | 'connectedFolders' | 'connectors' | 'mail';
  /** Offered only where Battuta runs on a server (spec 6, the server phase). */
  server?: true;
  /** In the group's «Avanzado» fold, out of the main row. */
  advanced?: true;
}

/** Every section, in the groups' order and then each group's tabs' order. */
export const SECTIONS: readonly SectionEntry[] = [
  { id: 'models', label: 'settings.models', group: 'ai' },
  { id: 'levels', label: 'settings.levels', group: 'ai' },
  { id: 'providers', label: 'settings.providers', group: 'ai' },
  { id: 'coordination', label: 'settings.coordination', group: 'ai', advanced: true },
  { id: 'appearance', label: 'settings.appearance', group: 'general' },
  { id: 'notifications', label: 'settings.notifications', group: 'general' },
  { id: 'shortcuts', label: 'shortcuts.title', group: 'general' },
  { id: 'modules', label: 'modules.title', group: 'general' },
  { id: 'network', label: 'settings.network', group: 'general' },
  { id: 'permissions', label: 'settings.permissions', group: 'security' },
  { id: 'trust', label: 'folderTrust.settingsTitle', group: 'security' },
  { id: 'folders', label: 'settings.folders', group: 'folders' },
  { id: 'connectedFolders', label: 'settings.connectedFolders', group: 'folders', module: 'connectedFolders' },
  { id: 'trash', label: 'settings.trash', group: 'data' },
  { id: 'history', label: 'settings.history', group: 'data', module: 'history' },
  { id: 'backup', label: 'settings.backup', group: 'data' },
  { id: 'tracing', label: 'settings.tracing', group: 'data' },
  { id: 'cleanup', label: 'worktree.cleanup', group: 'data', module: 'worktrees' },
  { id: 'mail', label: 'settingsMail.section', group: 'mail', module: 'mail' },
  { id: 'connectors', label: 'settings.connectors', group: 'connectors', module: 'connectors' },
  { id: 'server', label: 'settings.server', group: 'server', server: true },
  { id: 'about', label: 'settings.about', group: 'about' },
  { id: 'firstSteps', label: 'firstSteps.name', group: 'about' },
  { id: 'demo', label: 'settings.demo', group: 'about' },
];

/**
 * Where Ajustes opens, for everyone and in every profile: Asistentes y proveedores, the section most
 * used. Its group opens there too; its tabs keep their order.
 */
export const ENTRY_SECTION: Section = 'providers';

/** Old links (#/settings/general) land where that content went. */
const ALIAS: Record<string, Section> = { general: 'appearance' };

/** A section is offered when its module is on and, for Servidor, Battuta runs on a server. */
export const isShown = (entry: SectionEntry): boolean => (!entry.module || isOn(entry.module)) && (!entry.server || !!appState.value?.capabilities?.server)
  && (entry.id !== 'tracing' || technicalOn() || tracingEnabled.value || (route.value === 'settings' && routeId.value === 'tracing'));

/** The group a section is in. */
export const sectionGroup = (id: Section): SectionGroup => SECTIONS.find((s) => s.id === id)!.group;

/** A group's sections that are on offer now, in their tabs' order. */
export const groupSections = (group: SectionGroup): SectionEntry[] => SECTIONS.filter((s) => s.group === group && isShown(s));

/** The groups the menu offers, in its order: one with nothing visible is not a place. */
export const visibleGroups = (): { id: SectionGroup }[] => SECTION_GROUPS.filter((id) => groupSections(id).length > 0).map((id) => ({ id }));

/** Where a group opens: the entry section in its own group, else its first visible section; the entry section when it has none. */
export const groupEntry = (group: SectionGroup): Section => {
  const shown = groupSections(group);
  return shown.some((s) => s.id === ENTRY_SECTION) ? ENTRY_SECTION : shown[0]?.id ?? ENTRY_SECTION;
};

/** A group's own name: a lone section's group is named after it (Correo, Conectores, Servidor), and Acerca de after its first. */
const GROUP_LABEL: Partial<Record<SectionGroup, Key>> = {
  ai: 'settings.groups.ai',
  general: 'settings.groups.general',
  security: 'settings.groups.security',
  folders: 'settings.groups.folders',
  data: 'settings.groups.data',
};
export const groupLabel = (group: SectionGroup): Key => GROUP_LABEL[group] ?? SECTIONS.find((s) => s.group === group)!.label;

/**
 * The section an address names. A section off by its module opens the first visible one of its group
 * (its place is still there); an unknown address, or one whose group has nothing visible, opens the
 * entry section. The old link to `general` lands on Apariencia, where that content went.
 */
export const sectionFor = (id: string): Section => {
  const named = SECTIONS.find((s) => s.id === id);
  if (named) return isShown(named) ? named.id : groupEntry(named.group);
  const alias = ALIAS[id];
  return alias ? sectionFor(alias) : ENTRY_SECTION;
};
