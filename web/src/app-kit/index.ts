import { computed } from '@preact/signals';
import { appState, t } from '../store.ts';
import { catalogKey, type Lang } from '../../../src/shared/i18n/t.ts';
import { shownModelText } from '../model-names.ts';
import { defaultFor, providerList, usesPageCatalog } from '../models.ts';
import { CLAUDE, parseRef } from '../../../src/shared/models.ts';
import { ASSISTANT_NAMES, KNOWN_ASSISTANTS } from '../../../src/shared/assistants.ts';

/**
 * `@battuta/app-kit/web`: the only door of the page an installed app imports (docs/spec.md,
 * «Aplicaciones»); the build points that name here (scripts/web-build.ts). Every name it exports is
 * part of the contract: adding one is allowed, changing or removing one needs a new contract version
 * (test/web-app-registry.test.ts keeps the list). It holds what is stable and general, only what an
 * app uses today; what has an app's own shape the app keeps a copy of.
 */
export { registerApp } from './list.ts';
export { RailSub } from './RailSub.tsx';
export type { AppComposer, AppPage, AppRail, AppSessionParts, AppTurnRow } from './list.ts';
export { launchSession, openLaunchBox } from './launch.ts';

// The design pieces (#/design).
export {
  ActionMenu, BannerBar, Button, ChartFrame, Checkbox, Dialog, EmptyNotice, EmptyPane, Field, IconButton, Input, ListRow, Page, PageTabs,
  PaperSheet, PopoverMenu, SegmentedControl, Select, Sheet, StatusBadge, Switch, TextArea, TypeLabel, useMedia,
} from '../design/primitives.tsx';
export { DesignIcon, type IconName } from '../design/Icon.tsx';
export { NARROW_QUERY } from '../design/layout.ts';

// Where the person is, and where to take them.
export { go, now, openSession, routeId, routeQuery, routeRest } from '../store.ts';
export { isOn } from '../modules.ts';

// What the page says and saves.
export { showToast, showToastActions } from '../toast.ts';
export { saveResponse } from '../backup.ts';
export { saveAs } from '../panels/FileViews.tsx';
export { printDocument } from '../print.ts';
export { pageTitle } from '../page-title.ts';
export { ago, longDate } from '../format.ts';

// Battuta's own requests, with the person's sign-in.
export { ApiError, post, request, sessionHeader } from '../api/http.ts';

// Models, as the rest of the page names and picks them.
export { ModelMenu } from '../components/ModelPicker.tsx';
export { ModelText } from '../components/ModelText.tsx';
export { assistantsOfModel } from '../models.ts';
// The types its plug points hand it (a session, a project, a mention in the box).
export type { ProjectView, SessionSummary } from '../../../src/shared/api.ts';
export type { Mention } from '../components/composer/useComposerInput.ts';

// A page drawn live in its screen: its recipe checked by the same rules as the box.
export { validateRecipe } from '../../../src/shared/pages/validate.ts';

/** One of the app's own texts (its `messages`, keys starting with its id) in the person's language. */
export const appText = (key: string, vars?: Record<string, string | number>): string => t.value(catalogKey(key), vars);

/** The person's language, as the page speaks it. */
const lang = computed<Lang>(() => appState.value?.lang ?? 'es');
export const personLang = (): Lang => lang.value;

/** A model as the page names it (`claude/opus` → «Claude · Opus»). */
export const modelText = (ref: string | null): string => shownModelText(ref);

/** The assistants ready in this Battuta now, in the order the page offers them (who can run a session). */
export const readyAssistants = (): readonly string[] => appState.value?.ready ?? [];

/** Every assistant Battuta can run, ready or not, in the same order (a model may be chosen before its assistant is ready). */
export const knownAssistants = (): readonly string[] => KNOWN_ASSISTANTS;

/** An assistant's name as the page says it (`claude-code` → «Claude Code»). */
export const assistantName = (id: string): string => (ASSISTANT_NAMES as Record<string, string>)[id] ?? id;

/** Who serves a provider's models, by name (`claude` → «Anthropic»; else its card's name): where a session's words go. */
export const providerName = (provider: string): string =>
  (provider === CLAUDE ? 'Anthropic' : providerList.value.find((p) => p.id === provider)?.name ?? provider);

/**
 * What a new session of an assistant runs on when no model is said (Ajustes' default for it): the
 * model, null when only the assistant's own default (its account) is known, and who serves it; the
 * provider is null too when the assistant picks both itself and the page cannot name them.
 */
export function sessionDefault(assistant: string): { model: string | null; provider: string | null } {
  const model = defaultFor(assistant).model;
  if (model) return { model, provider: parseRef(model).provider };
  return { model: null, provider: usesPageCatalog(assistant) ? CLAUDE : null };
}
