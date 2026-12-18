import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { SessionProposalView } from '../../../src/shared/api.ts';
import { CLAUDE, parseRef, validModelRef } from '../../../src/shared/models.ts';
import { api, ApiError } from '../api.ts';
import { Button, Sheet, StatusBadge } from '../design/primitives.tsx';
import { ago } from '../format.ts';
import { shownModelText } from '../model-names.ts';
import { defaultFor, loadProviderModels } from '../models.ts';
import { launchFailure, launchProposal, proposalName, proposerAssistant, suggestionOf } from '../session-proposal-actions.ts';
import { sessionProposals } from '../session-proposals.ts';
import { projectName, projects, sessions } from '../sessions.ts';
import { toastWorktreeRefusal } from '../worktree-refusal.ts';
import { anchorToChat, appState, go, inboxOrigin, openSession, now, t } from '../store.ts';
import { showToast } from '../toast.ts';
import { isObsolete } from '../../../src/shared/proposal-staleness.ts';
import { staleWords, turnProposals, turnProposalStaleness, type TurnProposal } from '../turn-proposals.ts';

const subtitleOf = (sessionId: string, projectPath: string | null, kind: string, at: number): string => {
  const coordinator = sessions.value.find((s) => s.id === sessionId);
  const by = coordinator?.name ?? sessionId.slice(0, 8);
  const project = projectPath ? projectName(projectPath) : coordinator ? projectName(coordinator.projectPath) : '—';
  return `${by} · ${project} · ${kind} · ${ago(appState.value?.lang ?? 'es', at, now.value)}`;
};

/**
 * A session a coordinator proposed (spec 6), in the detail of Te toca: what it proposes, why and its
 * first message; Lanzar (with the defaults of Ajustes) · Ver en su chat · Descartar.
 */
export function SessionProposalDetail({ proposal, onDone }: { proposal: SessionProposalView; onDone?: () => void }): VNode {
  // Read live: answered anywhere (its chat card, another tab), the detail closes.
  const live = (sessionProposals.value ?? []).find((x) => x.id === proposal.id);
  useEffect(() => {
    if (!live) onDone?.();
  }, [!live]);
  return live ? <SessionProposalSheet p={live} onDone={onDone} /> : <></>;
}

function SessionProposalSheet({ p, onDone }: { p: SessionProposalView; onDone?: () => void }): VNode {
  const tr = t.value;
  const name = proposalName(p);
  // Only a suggestion that exists and is not the default already; a compatible provider's models
  // are read for it, as the chat card does.
  const suggestedProvider = p.draft.model && validModelRef(p.draft.model) ? parseRef(p.draft.model).provider : null;
  useEffect(() => {
    if (suggestedProvider && suggestedProvider !== CLAUDE) loadProviderModels(suggestedProvider);
  }, [suggestedProvider]);
  // For the assistant «Lanzar» starts it with (`launchProposal`): the proposer's, Claude Code for one
  // without; against that assistant's own default, as the launch and the chat card take it.
  const proposer = proposerAssistant(p);
  const s = suggestionOf(p.draft.model, defaultFor(proposer).model, proposer);
  const suggested = s && (s.state === 'same' || s.state === 'other') ? s.ref : null;
  const [busy, setBusy] = useState(false);
  const act = async (fn: () => (Promise<unknown>)) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      // A new worktree that could not be made: why, and the Git panel when that is the way out.
      if (toastWorktreeRefusal(e, projects.value.find((x) => x.path === p.projectPath)?.id)) return;
      showToast(launchFailure(e instanceof ApiError ? e.message : e instanceof Error ? e.message : '', tr));
    } finally {
      setBusy(false);
    }
  };
  const launch = () =>
    act(async () => {
      const id = await launchProposal(p);
      if (!id) return;
      showToast(tr('sessionProposal.launchedToast', { name }), undefined);
      openSession(id);
    });
  const discard = () =>
    act(async () => {
      await api.sessionProposals.discard(p.id);
      onDone?.();
    });
  const kind = tr('card.kind.proposedSession');
  return (
    <Sheet title={name} subtitle={subtitleOf(p.sessionId, p.projectPath, kind, p.createdAt)} actions={<StatusBadge tone="amber">{kind}</StatusBadge>}>
      <p class="ds-ui">{tr('sessionProposal.turnPhrase', { name })}</p>
      {p.draft.why ? <p class="ds-meta">{p.draft.why}</p> : null}
      {/* Launched from here it takes the default; the suggestion is chosen on the chat card. */}
      {suggested ? <p class="ds-meta">{tr('sessionProposal.turnSuggests', { model: shownModelText(suggested) })}</p> : null}
      <pre class="bt-turn-code">{p.draft.prompt.length > 240 ? `${p.draft.prompt.slice(0, 240)}…` : p.draft.prompt}</pre>
      <div class="bt-turn-actions">
        <Button variant="primary" size="sm" ai disabled={busy} onClick={() => void launch()}>
          {tr('sessionProposal.launch')}
        </Button>
        {/* A detail of Te toca: the session opens with the Bandeja's list beside it (issue 189). */}
        <Button variant="secondary" size="sm" onClick={() => openSession(p.sessionId, { from: inboxOrigin() })}>
          {tr('sessionProposal.seeInChat')}
        </Button>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => void discard()}>
          {tr('sessionProposal.discard')}
        </Button>
      </div>
    </Sheet>
  );
}

const KIND = { routine: 'card.kind.proposedRoutine', skill: 'card.kind.proposedSkill', recipe: 'card.kind.proposedRecipe' } as const;
const PHRASE = { routine: 'turnProposal.routinePhrase', skill: 'turnProposal.skillPhrase', recipe: 'turnProposal.recipePhrase' } as const;

/**
 * A routine, a skill or a recipe a session proposed: «Ver la propuesta» takes the chat to its card,
 * where it is set up and accepted; «Descartar» answers it here.
 */
export function OtherProposalDetail({ proposal, onDone }: { proposal: TurnProposal; onDone?: () => void }): VNode {
  const live = turnProposals(sessions.value).find((x) => x.kind === proposal.kind && x.id === proposal.id);
  useEffect(() => {
    if (!live) onDone?.();
  }, [!live]);
  return live ? <OtherProposalSheet p={live} onDone={onDone} /> : <></>;
}

function OtherProposalSheet({ p, onDone }: { p: TurnProposal; onDone?: () => void }): VNode {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  const discard = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await (p.kind === 'routine' ? api.discardProposal(p.id) : api.library.discard(p.id));
      showToast(tr('turnProposal.discarded'));
      onDone?.();
    } catch (e) {
      showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' }));
    } finally {
      setBusy(false);
    }
  };
  const kind = tr(KIND[p.kind]);
  const stale = turnProposalStaleness(p);
  const obsolete = isObsolete(stale);
  // A routine you already have: said in a sentence, with the way to open it and compare.
  const existing = stale?.state === 'exists' ? stale.existing ?? null : null;
  return (
    <Sheet title={p.name} subtitle={subtitleOf(p.sessionId, p.projectPath, kind, p.createdAt)} actions={<>{obsolete && !existing && <StatusBadge tone="green">{tr(staleWords(p, stale))}</StatusBadge>}<StatusBadge tone="amber">{kind}</StatusBadge></>}>
      <p class="ds-ui">{tr(PHRASE[p.kind], { name: p.name })}</p>
      {existing ? <p class="ds-ui">{tr(staleWords(p, stale))}</p> : null}
      <div class="bt-turn-actions">
        {obsolete ? (
          <>
            <Button variant="primary" size="sm" disabled={busy} onClick={() => void discard()}>
              {tr('sessionProposal.discard')}
            </Button>
            {existing ? (
              <Button variant="secondary" size="sm" onClick={() => go('routines', `r-${existing.id}`)}>
                {tr('routines.proposal.openExisting')}
              </Button>
            ) : null}
            <Button variant="secondary" size="sm" onClick={() => anchorToChat(p.sessionId, p.id, inboxOrigin())}>
              {tr('turnProposal.see')}
            </Button>
          </>
        ) : (
          <>
            <Button variant="primary" size="sm" onClick={() => anchorToChat(p.sessionId, p.id, inboxOrigin())}>
              {tr('turnProposal.see')}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void discard()}>
              {tr('sessionProposal.discard')}
            </Button>
          </>
        )}
      </div>
    </Sheet>
  );
}
