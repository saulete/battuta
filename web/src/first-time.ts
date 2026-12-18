import { signal } from '@preact/signals';

/**
 * Where the page goes once the first time is answered: its screen says it («Empezar»), and on a
 * server the profile question still comes before the shell. These signals carry that landing across
 * the screens without touching either one, and it is kept in the tab's session so a reload in between
 * still lands.
 */

const KEY = 'battuta.firstTimeSpace';

/** The project to open, and the session to open instead when «Empezar» started one (the demo's minutes). */
export interface Landing { project: string; session?: string }

const read = (): Landing | null => {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    // A tab from before kept only the project's id.
    if (!raw.startsWith('{')) return { project: raw };
    const v = JSON.parse(raw) as Partial<Landing>;
    return typeof v.project === 'string' ? { project: v.project, ...(typeof v.session === 'string' ? { session: v.session } : {}) } : null;
  } catch { return null; }
};

/** Where to go once no question is left (app.tsx). */
export const firstTimeSpace = signal<Landing | null>(read());

/** The project whose box takes the focus when it opens (Project.tsx), cleared there. */
export const focusLaunch = signal<string | null>(null);

/** After the profile, open this project or session (also if the page is reloaded in between). */
export function landAfterProfile(project: string, session?: string): void {
  const l: Landing = { project, ...(session ? { session } : {}) };
  firstTimeSpace.value = l;
  try { sessionStorage.setItem(KEY, JSON.stringify(l)); } catch { /* private mode: this tab's signal is enough */ }
}

/** Nothing to open after the profile: forget a landing kept from before. */
export function noLanding(): void {
  firstTimeSpace.value = null;
  try { sessionStorage.removeItem(KEY); } catch { /* private mode */ }
}
