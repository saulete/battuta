import { useEffect, useState } from 'preact/hooks';
import { shownModelText } from '../model-names.ts';
import { ModelText } from './ModelText.tsx';
import type { ComponentChildren } from 'preact';
import { t, openSession, repoCreated, appState } from '../store.ts';
import { can } from '../assistants.ts';
import { api, ApiError } from '../api.ts';
import { toastWorktreeRefusal } from '../worktree-refusal.ts';
import { sessions, projects } from '../sessions.ts';
import { sessionProposals } from '../session-proposals.ts';
import { defaults, labelOf, MODE_ICON, loadProviderModels, defaultFor, assistantsOfModel, choiceOf, effortToSend, modesFor } from '../models.ts';
import { ModelMenu, ModeMenu, EffortPicker, modelButtonLabel } from './ModelPicker.tsx';
import { parseRef, CLAUDE, validModelRef } from '../../../src/shared/models.ts';
import { ASSISTANT_NAMES, type AssistantId } from '../../../src/shared/assistants.ts';
import { showToast } from '../toast.ts';
import { launchProposal, launchFailure, proposalName, suggestionOf, runSettings, proposerAssistant, proposalMode } from '../session-proposal-actions.ts';
import { Pill, AssistantPill } from './Pill.tsx';
import { LevelPicker, levelVariant } from './LevelPicker.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { Button, StatusBadge } from '../design/primitives.tsx';
import type { ChatItem } from '../../../src/shared/chat.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { isOn } from '../modules.ts';

/**
 * A session this one proposed with propose_session (spec 6), in the style of the
 * Library's card: its name, why, what it starts with, where it works and how; it will answer to
 * this session. Lanzar · Descartar. Nothing is launched until the user says so.
 */
export function SessionProposalCard({ item, sessionId, lost, askAgain }: { item: Extract<ChatItem, { kind: 'session-proposal' }>; sessionId?: string; lost?: boolean; askAgain?: ComponentChildren }) {
  const tr = t.value;
  const list = sessionProposals.value;
  // In a chat, only a proposal of that session's own (a mark can name any id).
  const proposal = list?.find((p) => p.id === item.id && (!sessionId || p.sessionId === sessionId));
  // What Battuta keeps; the chat's copy, drawn again from the transcript, only shows.
  const d = proposal?.draft ?? item.draft;
  // Waiting in the chat but no longer in Battuta: said so, no buttons. Not loaded yet: waiting,
  // unless the card was drawn again from the transcript: that one waits for the list.
  // `lost` (the chat knows): it was lost in a restart, never answered nor proposed again.
  const live = item.status === 'waiting' && (list ? !!proposal : !item.restored);
  const coordinator = proposal ? sessions.value.find((s) => s.id === proposal.sessionId) : undefined;
  const project = proposal ? projects.value.find((p) => p.path === proposal.projectPath) : undefined;
  const name = proposalName({ draft: d });
  // Where it works, as the new session box decides it (spec 6), unless the proposal says.
  const [place, setPlace] = useState<{ busyBy: string | null; git?: boolean } | null>(null);
  useEffect(() => { if (live && project) void api.placement(project.id).then(setPlace, () => setPlace(null)); }, [live, project?.id, repoCreated.value]);
  const [where, setWhere] = useState<'auto' | 'main' | 'new'>(d.where === 'worktree' ? 'new' : d.where === 'main' ? 'main' : 'auto');
  const [menu, setMenu] = useState(false);
  // The model: the person's default, or the session's suggestion when that assistant serves it
  // and it is available; one of another provider is offered, marked, but never chosen by itself.
  const [modelMenu, setModelMenu] = useState(false);
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const suggestedProvider = d.model && validModelRef(d.model) ? parseRef(d.model).provider : null;
  // The card starts with the assistant the proposal suggests, or with the one that serves its
  // suggested model; else the proposer's. The person can change it.
  const proposer = proposerAssistant({ sessionId: proposal?.sessionId ?? sessionId ?? '' });
  const inferred = d.assistant ?? (d.model && validModelRef(d.model) ? assistantsOfModel(d.model)[0] : undefined);
  const [assistant, setAssistant] = useState<AssistantId>(inferred === 'claude-code' || inferred === 'opencode' ? inferred : proposer);
  const [assistantMenu, setAssistantMenu] = useState(false);
  // The mode it suggests while Ajustes allows it, else the person's default, until the person picks one.
  const [modePicked, setMode] = useState<string | null>(null);
  const startMode = proposalMode(d.permissionMode, defaults.value);
  const mode = modePicked ?? startMode;
  const bypassRefused = d.permissionMode === 'bypassPermissions' && !defaults.value.allowBypass;
  const [modeMenu, setModeMenu] = useState(false);
  const [level, setLevel] = useState<import('../../../src/shared/levels.ts').LevelId>(d.level ?? 'normal');
  const [levelPicked, setLevelPicked] = useState(d.level !== undefined);
  const ready = appState.value?.ready ?? [];
  const showAssistant = ready.length > 1 || (!!ready.length && !ready.includes(assistant));
  const assistantReady = ready.includes(assistant);
  const claude = assistant === 'claude-code';
  // Its suggestion is looked at for the chosen assistant; a provider's models are read when needed.
  useEffect(() => { if (live && suggestedProvider && suggestedProvider !== CLAUDE) loadProviderModels(suggestedProvider); }, [live, suggestedProvider]);
  // The saved default only for the chosen assistant when it serves it.
  const own = defaultFor(assistant).model;
  const suggestion = suggestionOf(d.model, own, assistant);
  const model = picked !== undefined ? picked : suggestion?.state === 'same' ? suggestion.ref : own;
  // A level chosen here shows its model; the launch sends the level, not the model, unless one is picked.
  const levelModel = level === 'normal' ? null : levelVariant(level, assistant)?.model ?? null;
  const shownModel = !levelPicked ? model : picked !== undefined ? picked : levelModel ?? model;
  // The effort: the assistant's default, or the one chosen here. A model change starts from the
  // default again; a level the model does not take is clipped on the way out.
  const choice = choiceOf(shownModel, assistant);
  const [effort, setEffort] = useState<string | null>(null);
  const [effortTouched, setEffortTouched] = useState(false);
  const shownEffort = effortTouched ? effort : d.effort ?? runSettings(shownModel, assistant).effort ?? null;
  const effectiveEffort = effortToSend(choice, shownEffort, assistant);
  const takeEffort = (e: string | null) => { setEffort(e); setEffortTouched(true); };
  // A mode the chosen model or the settings do not offer falls back to the default.
  useEffect(() => { if ((mode === 'auto' && !choice?.auto) || (mode === 'plan' && !can({ assistant }, 'plan')) || (mode === 'bypassPermissions' && !defaults.value.allowBypass)) setMode(mode === 'bypassPermissions' ? proposalMode(undefined, defaults.value) : 'default'); }, [mode, choice?.auto, assistant, defaults.value.allowBypass]);
  // Worktrees off: as without git, it works in the project's folder. Any assistant goes to a new
  // worktree: Battuta makes it before it starts.
  const noGit = place?.git === false || !isOn('worktrees');
  const target = noGit ? 'main' : where === 'auto' ? (place?.busyBy ? 'new' : 'main') : where;
  const [tail] = useState(() => Math.random().toString(36).slice(2, 6));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const df = defaults.value;
  const failed = (e: unknown) => {
    // A new worktree that could not be made: why, and the Git panel when trusting the repository is the way out.
    if (toastWorktreeRefusal(e, project?.id)) return;
    const code = e instanceof ApiError ? e.message : e instanceof Error ? e.message : '';
    showToast(launchFailure(code, tr));
  };
  const act = async (fn: () => (Promise<unknown>)) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); } catch (e) { failed(e); } finally { setBusy(false); }
  };
  const launch = () => act(async () => {
    // The same proposer the card looked at (its chat's session while Battuta's list is not read yet).
    const launched = await launchProposal({ id: item.id, draft: d, projectPath: proposal?.projectPath ?? '', sessionId: proposal?.sessionId ?? sessionId ?? '', createdAt: 0 }, target, tail, levelPicked ? picked : model, assistant, effortTouched ? effectiveEffort : undefined, mode, levelPicked ? level : undefined);
    if (!launched) return;
    showToast(tr('sessionProposal.launchedToast', { name }));
    openSession(launched);
  });
  const placeLabel = noGit ? tr('launch.placeMain') : where === 'auto' ? tr('launch.placeAuto') : tr(target === 'new' ? 'launch.placeNew' : 'launch.placeMain');
  return (
    <div class="panel proposal session-proposal" data-proposal-id={item.id} tabIndex={-1} role="group" aria-label={name}>
      <div class="proposal-head">
        <DesignIcon name="child" size={15} />
        <span class="proposal-name">{name}</span>
        <span class="cat">{tr('sessionProposal.title')}</span>
        <StatusBadge tone="accent">{tr('sessionProposal.answersHere')}</StatusBadge>
      </div>
      {d.why && <span class="meta proposal-note">{d.why}</span>}
      {/* How it would be launched, only while it waits: once launched, the session itself says it. */}
      {live && (
        <div class="meta proposal-note sp-facts">
          {project && <span><DesignIcon name="folder" size={13} /> {project.name}</span>}
          <LevelPicker value={level} assistant={assistant} onPick={(id, v) => { setLevel(id); setLevelPicked(true); setPicked(undefined); setEffort(null); setEffortTouched(false); if (v?.permissionMode) setMode(v.permissionMode); }} />
          {showAssistant ? (
            <span class="assistant-pill">
              <AssistantPill value={assistant} open={assistantMenu} onToggle={setAssistantMenu} onPick={(id) => { setAssistant(id); setPicked(undefined); setEffort(null); setEffortTouched(false); setAssistantMenu(false); }} />
            </span>
          ) : <span><DesignIcon name="sparkles" size={13} /> {ASSISTANT_NAMES[assistant]}</span>}
          {/* The place, only where there is a choice of it (Worktrees on). */}
          {!isOn('worktrees') ? null : !noGit ? (
            <Pill label={placeLabel} icon="git-branch" what={tr('sessionProposal.where')} open={menu} onToggle={setMenu} cls="place-pill">
              {(['auto', 'main', 'new'] as const).map((w) => (
                <button key={w} type="button" role="menuitemradio" aria-checked={where === w} class="menu-item" onClick={() => { setWhere(w); setMenu(false); }}>
                  <span class="grow">{tr(w === 'auto' ? 'launch.placeAuto' : w === 'main' ? 'worktree.optMain' : 'worktree.optNew')}</span>{where === w && <DesignIcon name="check" size={13} />}
                </button>
              ))}
            </Pill>
          ) : <span><DesignIcon name="git-branch" size={13} /> {placeLabel}</span>}
          <Pill label={<ModelText text={modelButtonLabel(shownModel, labelOf(shownModel), effectiveEffort, assistant)} />} cls="model-pill" menuCls="model-menu" open={modelMenu} onToggle={setModelMenu} title={tr('sessionProposal.model')} what={tr('sessionProposal.model')}>
            <ModelMenu value={shownModel} assistant={assistant} onPick={(ref) => { setPicked(ref); setEffort(null); setEffortTouched(false); setModelMenu(false); }} {...(claude ? {} : { onAssistantChooses: () => { setPicked(null); setEffort(null); setEffortTouched(false); setModelMenu(false); } })}
              effort={<EffortPicker choice={choice} assistant={assistant} effort={shownEffort} onEffort={takeEffort} />}
              {...(suggestion && (suggestion.state === 'same' || suggestion.state === 'other') ? { pinned: { ref: suggestion.ref, tag: tr('sessionProposal.suggested') } } : {})} />
          </Pill>
          <Pill label={<><DesignIcon name={MODE_ICON[mode] ?? 'hand'} size={13} />{tr(`modes.${mode}` as Key)}</>} menuCls="mode-menu" open={modeMenu} onToggle={setModeMenu} what={tr('session.mode')} cls="mode-pill">
            <ModeMenu assistant={assistant} mode={mode} choice={choice} onMode={(m) => { setMode(m); setModeMenu(false); }} />
          </Pill>
        </div>
      )}
      {live && d.modelCandidates?.length ? (
        <span class="meta proposal-note">
          {tr('sessionProposal.candidates')}{' '}
          {d.modelCandidates.map((c) => (
            <Button variant="link" key={c.ref} type="button" onClick={() => { setPicked(c.ref); if (c.assistant) setAssistant(c.assistant); setEffort(null); setEffortTouched(false); }}>
              {shownModelText(c.ref)} <StatusBadge>{tr(c.source === 'favorite' ? 'sessionProposal.sourceFavorite' : c.source === 'default' ? 'sessionProposal.sourceDefault' : c.source === 'level' ? 'sessionProposal.sourceLevel' : 'sessionProposal.sourceCatalog')}</StatusBadge>
            </Button>
          ))}
        </span>
      ) : null}
      {/* Drawn again from the transcript, or answered: what it suggested, only to read. */}
      {!live && d.model && validModelRef(d.model) && <span class="meta proposal-note">{tr('sessionProposal.suggested')}: <ModelText text={shownModelText(d.model)} /></span>}
      {live && !ready.includes(assistant) && <span class="meta proposal-note" role="status">{tr('sessionProposal.assistantNotReady')}</span>}
      {live && bypassRefused && <span class="meta proposal-note" role="status" data-mode-note="refused">{tr('sessionProposal.modeBypassOff', { mode: tr(`modes.${startMode}` as Key) })}</span>}
      {live && !bypassRefused && d.permissionMode && modePicked === null && <span class="meta proposal-note" data-mode-note="suggested">{tr('sessionProposal.modeSuggested', { mode: tr(`modes.${mode}` as Key) })}</span>}
      {live && suggestion && (
        <span class="meta proposal-note" data-suggestion={suggestion.state}>
          {tr(suggestion.state === 'checking' ? 'sessionProposal.suggestedChecking' : suggestion.state === 'unavailable' ? 'sessionProposal.suggestedUnavailable' : suggestion.state === 'other' ? 'sessionProposal.suggestedOther' : 'sessionProposal.suggestedNote',
            { model: validModelRef(suggestion.ref) ? shownModelText(suggestion.ref) : '—', default: shownModelText(suggestion.state === 'unavailable' ? model : own) })}
        </span>
      )}
      {live && place?.busyBy && target === 'new' && where === 'auto' && project && <span class="meta proposal-note">{tr('launch.whyNew', { by: place.busyBy, project: project.name })}</span>}
      <Button variant="link" class="sk-toggle" type="button" ariaExpanded={open} onClick={() => setOpen(!open)}>
        <DesignIcon name={open ? 'chevron-down' : 'chevron-right'} size={13} />{tr('sessionProposal.prompt')}
      </Button>
      {open && <pre class="sk-pre">{d.prompt}</pre>}
      {live ? (
        <div class="actions">
          {/* It launches a session: the AI rule's accent and ✦, as «Lanzar» in Te toca. */}
          {/* With its coordinator closed it is off and says why (the menus' rule), by keyboard and touch too. */}
          <Button variant="primary" size="sm" ai disabled={busy || !assistantReady || (picked === undefined && suggestion?.state === 'checking')} offReason={!assistantReady ? tr('sessionProposal.assistantNotReady') : coordinator?.status !== 'open' ? tr('sessionProposal.coordinatorClosed') : undefined} onClick={() => void launch()}>{tr('sessionProposal.launch')}</Button>
          <span class="spacer" />
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void act(() => api.sessionProposals.discard(item.id))}>{tr('sessionProposal.discard')}</Button>
        </div>
      ) : item.status === 'waiting' && item.restored && !list ? (
        /* Drawn again from the transcript, Battuta's list not read yet: nothing said until it is. */
        null
      ) : (
        <div class="actions">
          <StatusBadge tone={item.status === 'launched' ? 'green' : 'neutral'}>{tr(item.status === 'launched' ? 'sessionProposal.launched' : item.status === 'discarded' ? 'sessionProposal.discarded' : lost ? 'session.proposalLost' : 'sessionProposal.gone')}</StatusBadge>
          {item.status === 'launched' && item.sessionId && <Button variant="link" type="button" onClick={() => openSession(item.sessionId!)}>{tr('sessionProposal.open')}</Button>}
          {lost && askAgain && <><span class="spacer" />{askAgain}</>}
        </div>
      )}
    </div>
  );
}
