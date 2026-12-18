import { computed } from '@preact/signals';
import { appState, type Tab } from './store.ts';
import { MODULES, moduleOf, technicalIn } from '../../src/shared/modules.ts';
import type { CheckView, RoutinesView } from '../../src/shared/api.ts';
import type { Key } from '../../src/shared/i18n/t.ts';
import type { StatusAction } from './status-actions.ts';

/**
 * Which modules are on, from the state the server sends. A server from before Módulos
 * sends none: everything is on, as it was (but what is hidden).
 */
export const modulesOn = computed(() => new Set(appState.value?.modules?.on ?? MODULES.filter((m) => !m.hidden).map((m) => m.id)));
export const isOn = (id: string): boolean => modulesOn.value.has(id);

/**
 * Whether a development module is on (Terminal, Control de versiones, Worktrees): the technical
 * details depend on this, never on the starting point's name. Worktrees needs Control de versiones,
 * so either one is enough.
 */
export const technicalOn = (): boolean => technicalIn(isOn);

/**
 * A text and its `…Office` twin in both languages: the twin without the developer tools («tu
 * editor» where they say «el IDE»). Both are named whole, and the type makes the twin `key` + Office.
 */
export const officeKey = <K extends Key>(key: K, office: `${K}Office` & Key): Key => (technicalOn() ? key : office);

/** The module of a screen of the address, when it is off; null when it shows. */
export const screenOff = (route: string): string | null => { const m = moduleOf('screens', route); return m && !isOn(m) ? m : null; };

export const tabOn = (t: Tab): boolean => { const m = moduleOf('tabs', t); return !m || isOn(m); };

/** The tab a session or project shows: its first one when the asked one is off, or there is no terminal here. */
export const shownTab = (t: Tab, noTerminal: boolean): Tab => (!tabOn(t) || (t === 'terminal' && noTerminal) ? 'chat' : t);

/** Estado's checks, without those of a module that is off (Terminal off: node-pty is not missed). */
export const visibleChecks = (checks: CheckView[]): CheckView[] => checks.filter((c) => { const m = moduleOf('checks', c.id); return !m || isOn(m); });

/** Terminal off: what Estado would type in its terminal is copied instead. */
export const withoutTerminal = (a: StatusAction | null): StatusAction | null =>
  a?.kind === 'terminal' && !isOn('terminal') ? { kind: 'copy', label: 'status.actCopyCommand', text: a.command } : a;

/**
 * Rutinas off: the routines' own part goes (the list, proposals, runs waiting in Te toca); the
 * scheduled messages stay, they are the chat's. The server already answers so; this is for the events.
 */
export const routinesFor = (v: RoutinesView): RoutinesView => (isOn('routines') ? v : { ...v, routines: [], proposals: [], attention: [], templates: [] });
