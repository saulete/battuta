import type { ComponentChildren, ComponentType, VNode } from 'preact';
import type { IconName } from '../design/Icon.tsx';
import type { Mention } from '../components/composer/useComposerInput.ts';
import type { ProjectView, SessionSummary } from '../../../src/shared/api.ts';

/**
 * The apps of this page (docs/spec.md, «Aplicaciones»): what each one's page entry declares, and the
 * list the page's plug points read. Every app goes through it, built in or installed; nothing of the
 * page names one. This file imports no code of the page, so the router can ask it.
 */

/** A row of Te toca an app keeps: it waits for a decision and counts like the core's. */
export interface AppTurnRow {
  key: string;
  at: number;
  /** The project it belongs to: Te toca of one project shows only its own. */
  projectPath: string;
  title: string;
  subtitle: string;
  /** Its sheet, opened from the row; `done` closes it. */
  sheet: (done: () => void) => ComponentChildren;
}

/** What an app adds to the box of one of its sessions. */
export interface AppComposer {
  /** `@` in the box: its own names, before or instead of the folder's files. */
  mentions?: (q: string, signal: AbortSignal, files: () => Promise<Mention[]>) => Promise<Mention[]>;
  /** The box's text while the session waits for the person (`{name}`: the session's). */
  placeholder?: (name: string) => string;
  /** Above an empty box: `fill` writes a text in it without sending. */
  context?: (fill: (text: string) => void) => VNode | null;
}

/** What an app shows in a session of one of its projects. */
export interface AppSessionParts {
  /** Its panel beside the chat, the first work tab; `opensBeside`: open with it on a desktop. */
  panel?: { label: () => string; icon: IconName; view: ComponentType<{ session: SessionSummary }>; opensBeside?: boolean };
  /** A strip above the chat. */
  banner?: ComponentType<{ session: SessionSummary }>;
  /**
   * A hook, called on every render of a session's box (its own sessions or not, so the order of
   * hooks never changes): what it adds to the box, or null.
   */
  useComposer?: (session: SessionSummary | undefined) => AppComposer | null;
}

/** Its entry in the rail. */
export interface AppRail {
  /** A number that waits for the person: beside its name, a dot when the rail is folded. */
  count?: () => number;
  /** Its name with that number, for the screen reader and the folded rail's tip. */
  label?: () => string;
  /** Its own places, unfolded beneath it on its screens: a list of `RailSub`. */
  subs?: ComponentType;
}

export interface AppPage {
  /** Its id: its screen is `#/<id>` and its module has the same id. */
  id: string;
  icon: IconName;
  /** Its name in the person's language, as the navigations say it. */
  name: () => string;
  screen: ComponentType;
  rail?: AppRail;
  /** What the page reads at start and when the modules change. */
  load?: () => Promise<void> | void;
  /** Its server's event (`app.<id>`). */
  onEvent?: (data: unknown) => void;
  /** Its rows of Te toca, read inside a computed value (signals keep them live). */
  turnRows?: () => AppTurnRow[];
  /** How the lists of sessions name one of its projects; null: by the project's name. */
  placeName?: (p: ProjectView) => string | null;
  session?: AppSessionParts;
  /** Its screen draws edge to edge, like the core's lists (no page margin around it). */
  flush?: boolean;
  /**
   * Its part on a project's summary, beside the core's: a sheet that folds with `fold` (the core
   * remembers it per project; it is the sheet's own `fold`).
   */
  projectPart?: ComponentType<{ project: ProjectView; fold: { open: boolean; onToggle: () => void } }>;
  /** Its pages (made with one of its templates): seen elsewhere, they offer to open in its screen. */
  pages?: { open: (deliverableId: string) => void };
}

const APP_ID = /^[a-z][a-z0-9-]{2,31}$/;
const apps = new Map<string, AppPage>();

/** An app joins the page: once, by an id of its own. */
export function registerApp(page: AppPage): void {
  if (!APP_ID.test(page.id)) throw new Error(`app: «${page.id}» is not an app id`);
  if (apps.has(page.id)) throw new Error(`app: «${page.id}» is already on the page`);
  apps.set(page.id, page);
}

/** Every app on the page, in the order they joined. */
export const pageApps = (): readonly AppPage[] => [...apps.values()];
export const pageApp = (id: string | null | undefined): AppPage | undefined => (id ? apps.get(id) : undefined);
