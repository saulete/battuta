import { launchWithTrust } from './folder-trust.ts';
import { api } from './api.ts';
import { defaults, choiceOf, claudeChoices, providerList, providerModels, sameModel, defaultFor, effortToSend, usesPageCatalog } from './models.ts';
import { can } from './assistants.ts';
import { CLAUDE, parseRef, validModelRef } from '../../src/shared/models.ts';
import { projects, sessions } from './sessions.ts';
import { DEFAULT_ASSISTANT, savedAssistant, type AssistantId } from '../../src/shared/assistants.ts';
import { slug } from './worktree-name.ts';
import { isOn } from './modules.ts';
import { sessionProposalName } from '../../src/shared/proposal-names.ts';
import type { SessionProposalView } from '../../src/shared/api.ts';

/** The name it will have: the proposed one, else from its first message (as a new session). */
export const proposalName = (p: Pick<SessionProposalView, 'draft'>): string => sessionProposalName(p.draft);

/**
 * «Lanzar» (spec 6), from its chat card or from Te toca: with the defaults of Ajustes (6.22), in
 * the project's folder or a new worktree. `target` is the card's choice; without it, what the
 * proposal says, else as Nueva sesión decides (6.9): main unless someone already works there.
 */
/**
 * The model a session suggested, as the card sees it: none; `checking` while its provider's
 * models load; `unavailable` (badly written, unknown, or of a provider not configured or that did not
 * answer); `other` (another provider than the default's: it changes who is paid, so never chosen by
 * itself); `same` (it may come chosen).
 */
export type Suggestion = { ref: string; state: 'checking' | 'unavailable' | 'other' | 'same' } | null;
export function suggestionOf(model: string | undefined, defaultRef: string | null, assistant: AssistantId = DEFAULT_ASSISTANT): Suggestion {
  if (!model) return null;
  if (!validModelRef(model)) return { ref: model, state: 'unavailable' };
  const { provider } = parseRef(model);
  if (provider !== CLAUDE) {
    if (!providerList.value.some((x) => x.id === provider)) return { ref: model, state: 'unavailable' };
    const loaded = providerModels.value[provider];
    if (!loaded || loaded.state === 'loading') return { ref: model, state: 'checking' };
  }
  // «claude/opus-5.5» as the labels write it is the same model as «claude/opus-5-5».
  const ownCatalog = usesPageCatalog(assistant);
  const choice = choiceOf(model, assistant) ?? (ownCatalog && provider === CLAUDE ? claudeChoices.value.find((c) => sameModel(c.ref, model) || sameModel(c.label, model)) ?? null : null);
  if (!choice) return { ref: model, state: 'unavailable' };
  // The person's default already: nothing to suggest.
  if (sameModel(choice.ref, defaultRef ?? (ownCatalog ? claudeChoices.value.find((c) => c.isDefault)?.ref ?? null : null))) return null;
  const mine = defaultRef ? parseRef(defaultRef).provider : ownCatalog ? CLAUDE : choice.provider;
  return { ref: choice.ref, state: choice.provider === mine ? 'same' : 'other' };
}

/**
 * The mode a proposed session's card starts with: the one the session suggests while Ajustes allows
 * it, else the person's default (Manual when that is «Saltarse los permisos» no longer allowed).
 */
export function proposalMode(suggested: string | undefined, df: { permissionMode: string; allowBypass: boolean }): string {
  const allowed = (m: string) => m !== 'bypassPermissions' || df.allowBypass;
  if (suggested && allowed(suggested)) return suggested;
  return allowed(df.permissionMode) ? df.permissionMode : 'default';
}

/**
 * The assistant a proposal starts with: the one of the session that proposed it; Claude Code
 * when it is not known (a session from before assistants, or gone).
 */
export function proposerAssistant(p: Pick<SessionProposalView, 'sessionId'>): AssistantId {
  return savedAssistant(sessions.value.find((s) => s.id === p.sessionId)?.assistant);
}

/**
 * The effort and ultracode of Ajustes, kept only when the model takes them (as a routine's card does).
 * OpenCode: the effort whenever its model takes any (its engine translates it), never ultracode.
 */
export function runSettings(model: string | null, assistant: AssistantId = DEFAULT_ASSISTANT): { effort?: string; ultracode?: true } {
  const own = defaultFor(assistant);
  const c = choiceOf(model, assistant);
  const effort = effortToSend(c, own.effort, assistant);
  return { ...(effort ? { effort } : {}), ...(can({ assistant }, 'ultracode') && own.ultracode && (!c || c.ultracode) ? { ultracode: true as const } : {}) };
}

/**
 * «Lanzar» (spec 6). `model`: the one chosen on the card; without it (from Te toca), always the
 * default of Ajustes, never the session's suggestion. `assistant`: the card's; without it, the
 * proposer's.
 */
export async function launchProposal(p: SessionProposalView, target?: 'main' | 'new', tail = Math.random().toString(36).slice(2, 6), model?: string | null, assistant?: AssistantId, effort?: string | null, permissionMode?: string, level?: import('../../src/shared/levels.ts').LevelId): Promise<string | null> {
  let where = target;
  if (!where) {
    // As the card left alone: without git always main; else what the proposal says, or main unless someone works there.
    const project = projects.value.find((x) => x.path === p.projectPath);
    const place = project ? await api.placement(project.id).catch(() => null) : null;
    where = place?.git === false ? 'main' : p.draft.where === 'worktree' ? 'new' : p.draft.where === 'main' ? 'main' : place?.busyBy ? 'new' : 'main';
  }
  // With Worktrees off (spec 6) there is no new worktree, from Te toca or anywhere: always main.
  if (!isOn('worktrees')) where = 'main';
  const df = defaults.value;
  // Another assistant than Claude Code: with its own model or none (it chooses), never Claude Code's
  // default model or ultracode; its effort only with a model of its own (its engine translates it).
  // The place is every assistant's: Battuta makes a new worktree before any of them starts.
  const proposer = proposerAssistant(p);
  const picked = assistant ?? proposer;
  const claude = usesPageCatalog(picked);
  // The saved default only for the assistant that serves it.
  const own = defaultFor(picked);
  const chosen = model === undefined ? own.model : model;
  const base = model === undefined && claude
    ? { ...(own.effort ? { effort: own.effort } : {}), ...(own.ultracode ? { ultracode: true as const } : {}) }
    : runSettings(chosen, picked);
  const run = effort === undefined ? base : { ...(effort ? { effort } : {}), ...(base.ultracode ? { ultracode: true as const } : {}) };
  // Its folder's settings, not trusted: asked first, as for a new session; cancelled, null.
  // With a level, the model is not sent unless the card chose one: the server resolves the level
  // and its reserves (spec 6, phase 2). Without a level, as before.
  const chosenForSend = level && model === undefined ? null : chosen;
  const made = await launchWithTrust((folderTrust) => api.sessionProposals.accept(p.id, {
    permissionMode: permissionMode ?? df.permissionMode, ...(level ? { level } : {}), ...(chosenForSend ? { model: chosenForSend } : {}), ...(level && effort === undefined ? {} : run),
    ...(where === 'new' ? { worktree: slug(proposalName(p), tail) } : {}),
    ...(picked !== proposer || !claude ? { assistant: picked } : {}),
    ...(folderTrust ? { folderTrust } : {}),
  }));
  return made?.sessionId ?? null;
}

/** Why «Lanzar» did not go, in words (the codes of the session-proposals route). */
export function launchFailure(code: string, tr: (k: 'sessionProposal.coordinatorClosed' | 'sessionProposal.coordinatorOutside' | 'sessionProposal.notWaiting' | 'sessionProposal.modelUnavailable' | 'sessionProposal.assistantOff' | 'sessionProposal.assistantModel' | 'effortPicker.unavailable' | 'files.failed', v?: Record<string, string>) => string): string {
  // The proposer's assistant is off here, or the model or the place are not its.
  if (code === 'assistant-unavailable') return tr('sessionProposal.assistantOff');
  if (code === 'assistant-model' || code === 'not-for-assistant') return tr('sessionProposal.assistantModel');
  if (code === 'not-found') return tr('sessionProposal.notWaiting');
  if (code === 'coordinator-closed') return tr('sessionProposal.coordinatorClosed');
  if (code === 'coordinator-outside') return tr('sessionProposal.coordinatorOutside');
  if (code === 'model-unavailable') return tr('sessionProposal.modelUnavailable');
  // The model is known to take no effort.
  if (code === 'effort-unavailable') return tr('effortPicker.unavailable');
  return tr('files.failed', { detail: code });
}
