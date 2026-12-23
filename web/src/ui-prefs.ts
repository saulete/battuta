import { MAX_GIT_OFFERS, MAX_PROJECT_FOLDS, isProjectFoldId, type AppState, type BrandConfig, type PanelFold, type PanelFolds, type ProjectFolds, type ProjectPanel, type SessionFolds, type SkinId, type UiPrefs } from '../../src/shared/api.ts';
import { defaultTasksPrefs } from '../../src/shared/tasks.ts';
import { appState } from './store.ts';
import { api } from './api.ts';
import { isOpen } from './context-lists.ts';

/** One block, never two and never none: the server refuses an empty patch. */
export type UiPrefsPatch = { sidebar: UiPrefs['sidebar'] } | { context: UiPrefs['context'] } | { folds: PanelFolds } | { keys: { letters: boolean } } | { recents: { hours: number } } | { files: { showHidden: boolean } } | { skin: { id: SkinId } } | { gitOfferDismissed: string[] } | { projectFolds: ProjectFolds } | { sessionFolds: SessionFolds } | { firstSteps: NonNullable<UiPrefs['firstSteps']> } | { tasks: Partial<NonNullable<UiPrefs['tasks']>> };

const VALID_SKINS = new Set<SkinId>(['warm', 'corp', 'terra']);
const isSkinId = (v: unknown): v is SkinId => typeof v === 'string' && VALID_SKINS.has(v as SkinId);

/** Resolves the active skin and whether server branding locks it. */
export function resolveActiveSkin(state: AppState | null): { skin: SkinId; locked: boolean } {
  const lockedSkin = state?.brand?.lockedSkin;
  if (isSkinId(lockedSkin)) return { skin: lockedSkin, locked: true };
  const userSkin = state?.ui?.skin?.id;
  if (isSkinId(userSkin)) return { skin: userSkin, locked: false };
  return { skin: 'warm', locked: false };
}

const BRAND_FIELDS: readonly [keyof Pick<BrandConfig, 'accent' | 'canvas' | 'chrome' | 'surface' | 'ink' | 'radius'>, string][] = [
  ['accent', '--brand-accent'],
  ['canvas', '--brand-canvas'],
  ['chrome', '--brand-chrome'],
  ['surface', '--brand-surface'],
  ['ink', '--brand-ink'],
  ['radius', '--brand-radius'],
];

const SAFE_BRAND_VALUE = /^[a-zA-Z0-9#%(),.\s/+-]{1,80}$/;

function safeBrandValue(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || !SAFE_BRAND_VALUE.test(trimmed)) return null;
  if (/(?:url|expression)\s*\(/i.test(trimmed)) return null;
  return trimmed;
}

/** The theme the page shows now, so the preview opens on it (a «system» theme follows the computer). */
export const pageTheme = (): 'light' | 'dark' => {
  const theme = appState.value?.theme;
  if (theme === 'dark' || theme === 'light') return theme;
  return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
};

/** Syncs safe Layer 1 `--brand-*` CSS custom property overrides onto `style`, clearing absent ones. */
export function applyBrandOverrides(brand: BrandConfig | undefined | null, style: CSSStyleDeclaration): void {
  for (const [key, prop] of BRAND_FIELDS) {
    const val = safeBrandValue(brand?.[key]);
    if (val) style.setProperty(prop, val);
    else style.removeProperty(prop);
  }
}

/**
 * One block of ui.json, saved without dropping the others (spec 6). The rail, the context panel's
 * width and its folds each own a block, and can change in the same session: they post only theirs
 * and the server merges it, but the page's own state is updated whole here so none goes stale.
 */
export function saveUiPrefs(patch: UiPrefsPatch) {
  const s = appState.value;
  if (!s) return;
  // A save of Tareas names only the field it changes; the page keeps the rest of the block it has.
  const ui: UiPrefs = 'tasks' in patch
    ? { ...s.ui, tasks: { ...(s.ui.tasks ?? defaultTasksPrefs()), ...patch.tasks } }
    : { ...s.ui, ...patch };
  appState.value = { ...s, ui };
  // The page keeps what was asked as it draws it; a save that fails does not undo the drag, and
  // never becomes a rejection nobody hears.
  void api.saveUi(patch as Partial<UiPrefs>).catch(() => {});
}

/**
 * Unfolds or folds one block of the context panel for this person: kept in ui.json, so it
 * stays the same in every session and after a reload. Read at the click, not at the draw, so two
 * quick clicks on two blocks keep both.
 */
export function toggleFold(key: PanelFold) {
  const folds = appState.value?.ui.folds ?? {};
  saveUiPrefs({ folds: { ...folds, [key]: !isOpen(folds, key) } });
}

/** The projects whose offer of developer tools this person answered (none by default). */
export const gitOfferDismissed = (): string[] => appState.value?.ui.gitOfferDismissed ?? [];

/**
 * The offer of developer tools answered for a project, «Encender» or «No, gracias»: never offered
 * there again, for this person. Read at the click; the oldest go first past the limit.
 */
export function dismissGitOffer(projectId: string): void {
  const now = gitOfferDismissed();
  if (now.includes(projectId)) return;
  saveUiPrefs({ gitOfferDismissed: [...now, projectId].slice(-MAX_GIT_OFFERS) });
}

/** A panel of a project's page is unfolded unless this person folded it there. */
export const isPanelOpen = (projectId: string, panel: ProjectPanel): boolean => {
  const all = appState.value?.ui.projectFolds;
  // Its own entry only: never a name every object has (`constructor`…).
  return !(all && Object.hasOwn(all, projectId) ? all[projectId]! : []).includes(panel);
};

/**
 * Folds or unfolds a panel of a project's page for this person, remembered in ui.json for that
 * project. Read at the click, so two quick clicks keep both; the project just touched becomes the
 * newest, and past the limit the one touched longest ago is forgotten (its panels unfold).
 */
export function toggleProjectPanel(projectId: string, panel: ProjectPanel): void {
  // One the server would refuse is never put in: the whole block would fail to save, for every project.
  if (!isProjectFoldId(projectId)) return;
  const all = appState.value?.ui.projectFolds ?? {};
  const was = Object.hasOwn(all, projectId) ? all[projectId]! : [];
  const now = was.includes(panel) ? was.filter((x) => x !== panel) : [...was, panel];
  const rest = Object.entries(all).filter(([id]) => id !== projectId);
  const next = now.length ? [...rest, [projectId, now] as const] : rest;
  saveUiPrefs({ projectFolds: Object.fromEntries(next.slice(-MAX_PROJECT_FOLDS)) });
}

/**
 * Whether the one-letter shortcuts act (J, K, A, D, 1–9 in Te toca, J in a session): on unless the
 * person turned them off in Ajustes › Atajos (WCAG 2.1.4: voice control or a stray key never
 * allows or answers anything). Read at the key press, so a change applies at once.
 */
export const lettersOn = (): boolean => appState.value?.ui.keys?.letters !== false;
