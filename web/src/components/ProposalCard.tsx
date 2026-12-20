import { useEffect, useState } from 'preact/hooks';
import { ModelText } from './ModelText.tsx';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { t, appState, go, repoCreated } from '../store.ts';
import { Button, Input, StatusBadge, TextArea } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { confirmed } from '../confirm.ts';
import { launchWithTrust } from '../folder-trust.ts';
import { routinesView, routinesLoaded, loadRoutines, scheduleText, commandLine, when, notifyKey } from '../routines.ts';
import { sessions, projects, sessionById } from '../sessions.ts';
import { showToast } from '../toast.ts';
import { AssistantPill, Pill } from './Pill.tsx';
import { firstReadyAssistant, savedAssistant, type AssistantId } from '../../../src/shared/assistants.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { automationAsked, automationAvailable, automationViews, automateWords, openAutomateTab, takeServerDraft } from '../automation.ts';
import { ModelMenu, ModeMenu, EffortPicker, modelButtonLabel } from './ModelPicker.tsx';
import { choiceOf, labelOf, defaults, MODE_ICON, effortToSend } from '../models.ts';
import { defaultRoutineMode } from '../builder/form-model.ts';
import type { ChatItem, RoutineDraft } from '../../../src/shared/chat.ts';
import type { AcceptChoice, RunChoice, RoutineMode } from '../../../src/shared/api.ts';
import { isOn } from '../modules.ts';
import { recipesView, loadRecipes, recipeOf, recipeRef } from '../recipes.ts';
import { RecipeFields, RecipeAttachments, RecipeIndications, missingFields, type Picked } from './RecipeForm.tsx';
import { SchedulePicker } from './SchedulePicker.tsx';
import { routineStaleness } from '../../../src/shared/proposal-staleness.ts';
import { ROUTINE_FIELD } from '../proposal-words.ts';

/**
 * How the runs will work, as the card shows them before «Crear» (spec 6 «Cómo corre cada
 * ejecución»): the session's suggestion, changed by the user. A mode left alone follows the model.
 */
function useRunChoice(d: RoutineDraft) {
  // Which assistant runs it: Claude Code unless another is chosen; its model then is picked for it.
  // A change starts from the routine it replaces, when the proposal does not say.
  const replaced = d.replaces ? routinesView.value.routines.find((r) => r.id === d.replaces) : undefined;
  // A new routine the proposal names none for: the first assistant ready, so Claude Code turned off is never chosen.
  const first: AssistantId = firstReadyAssistant(appState.value?.ready);
  // The routine it changes keeps its own: Claude Code for one saved without (the server's rule too).
  const start: AssistantId = d.assistant ?? (replaced ? savedAssistant(replaced.assistant) : first);
  const [assistant, setAssistant] = useState<AssistantId>(start);
  // A model of Claude Code's is never kept for another assistant the card chose by itself.
  const [model, setModel] = useState<string | null>(d.assistant || replaced?.assistant || start === 'claude-code' ? d.model ?? null : null);
  const [effort, setEffort] = useState<string | null>(d.effort ?? null);
  const [picked, setPicked] = useState<RoutineMode | null>(d.permissionMode ?? null);
  const [where, setWhere] = useState<'main' | 'worktree'>(d.where ?? 'main');
  const choice = choiceOf(model, assistant);
  // OpenCode's engine translates the level to its model's: kept unless the model takes none.
  const effortOk = effortToSend(choice, effort, assistant);
  const mode = picked ?? defaultRoutineMode(model);
  const send: RunChoice = d.kind === 'script' ? { where } : { assistant, model, effort: effortOk as RunChoice['effort'], permissionMode: mode, where };
  const pickAssistant = (a: AssistantId) => { setAssistant(a); setModel(a === 'claude-code' ? d.model ?? null : null); };
  return { assistant, pickAssistant, model, setModel, effortOk, setEffort, mode, setMode: setPicked, where, setWhere, choice, send };
}

/**
 * A routine a session proposed with Battuta's tool (rule 6), as the mockup's card: name, kind and
 * project; when, what; how each run works (model, permissions and effort, where), which the user
 * may change before «Crear»; how it was tested; Crear · Probar ahora una vez · Descartar.
 */
export function ProposalCard({ item, sessionId }: { item: Extract<ChatItem, { kind: 'proposal' }>; sessionId?: string }) {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  // In a chat, only a proposal of that session's own (a mark can name any id).
  const proposal = routinesView.value.proposals.find((p) => p.id === item.id && (!sessionId || p.sessionId === sessionId));
  // A proposal of the session's «Automatizar» tab: while it is the open draft's, it says it is there.
  const tabView = sessionId ? automationViews.value[sessionId] : undefined;
  const inTab = tabView?.draft?.proposal?.id === item.id;
  // Saved from the tab: what the session made carries the proposal's name.
  const madeInTab = !inTab && !!tabView?.creations.some((c) => !c.missing && c.name === item.routine.name);
  // What Battuta keeps; the chat's copy, drawn again from the transcript, only shows.
  const d = proposal?.draft ?? item.routine;
  const live = item.status === 'waiting' && !!proposal;
  // What it still asks for: a routine already there, a change applied whole or in part.
  const stale = proposal ? routineStaleness(proposal.draft, routinesView.value.routines, proposal.projectPath) : null;
  const obsolete = stale?.state === 'exists' || stale?.state === 'applied';
  const missingWords = stale?.state === 'partial' ? stale.missing.map((x) => tr(ROUTINE_FIELD[x])) : [];
  // A card drawn before the routines were read (the session opened by its address): it reads them,
  // and until then says nothing about whether the proposal still waits.
  const unknown = item.status === 'waiting' && !proposal && !inTab && !madeInTab && !routinesLoaded.value;
  useEffect(() => { if (unknown) void loadRoutines().catch(() => {}); }, [unknown]);
  const replaces = d.replaces ? routinesView.value.routines.find((r) => r.id === d.replaces) : undefined;
  const projectPath = proposal?.projectPath ?? replaces?.projectPath ?? sessions.value.find((s) => s.id === proposal?.sessionId)?.projectPath;
  const project = projects.value.find((p) => p.path === projectPath);
  // A change that moves its routine to another project (spec 6): said on the card, never silently.
  // The routine changed may be the one this session's tab is changing (no `replaces`, «Arreglar»).
  const changed = replaces ?? (inTab && tabView?.draft?.routineId ? routinesView.value.routines.find((r) => r.id === tabView.draft!.routineId) : undefined);
  const moveTo = d.projectPath && d.projectPath !== (changed?.projectPath ?? projectPath) ? d.projectPath : undefined;
  // Worked out by the server, on the clock the routine will run by (the page's may be another zone's).
  const first = proposal?.first ?? null;
  const run = useRunChoice(d);
  const [menu, setMenu] = useState<'assistant' | 'model' | 'mode' | 'where' | 'notify' | null>(null);
  // When its runs reach Te toca: the usual one is a new routine's default, or the one the
  // routine being changed has; the person changes it here before «Crear».
  type Notify = NonNullable<RoutineDraft['notify']>;
  // Worked out at each draw, never fixed at mount: the routines may arrive after the card.
  const usual: Notify = replaces?.notify ?? 'files';
  // Only what the person picked is kept; untouched, what the proposal says, else the usual one.
  const [picked_, setNotify] = useState<Notify | null>(null);
  const notify: Notify = picked_ ?? d.notify ?? usual;
  // The session chose another than the usual one, and the person has not changed it: pointed out.
  const unusual = d.notify !== undefined && d.notify !== usual && notify === d.notify;
  const toggle = (m: NonNullable<typeof menu>) => (open: boolean) => setMenu(open ? m : null);
  // Without git there is no worktree (spec 6): the run works in the project's folder.
  const [git, setGit] = useState<boolean | null>(null);
  useEffect(() => { if (live && project) void api.placement(project.id).then((x) => setGit(x.git !== false), () => setGit(null)); }, [live, project?.id, repoCreated.value]);
  // Worktrees off: each run works in the project's folder, and nothing is offered.
  const noWorktrees = !isOn('worktrees');
  const noGit = git === false || noWorktrees;
  const failed = (e: unknown) => {
    const code = e instanceof Error ? e.message : '';
    showToast(code.includes('bypass-off') ? tr('routines.proposal.bypassOff') : code.includes('not-a-repo') ? tr('routines.proposal.notRepo') : code === 'forbidden' ? tr('projects.forbidden') : code.includes('assistant-model') ? tr('routines.proposal.assistantModel') : code.includes('assistant-off') ? tr('routines.proposal.assistantOff') : code === 'unknown-routine' ? tr('routines.proposal.routineGone') : code.includes('effort-unavailable') ? tr('effortPicker.unavailable') : tr('files.failed', { detail: code }));
  };
  // A routine that launches a recipe: its values are filled here, before «Crear».
  const ref = d.recipe;
  useEffect(() => { if (ref && !recipesView.value) void loadRecipes().catch(() => {}); }, [!!ref]);
  const recipe = recipeOf(ref ?? null, recipesView.value?.recipes);
  const [values, setValues] = useState<Record<string, string>>(ref?.values ?? {});
  const [picked, setPicked] = useState<Picked[]>(recipeRef(ref)?.attachments ?? []);
  const [indications, setIndications] = useState(ref?.indications ?? '');
  const [tried, setTried] = useState(false);
  const missing = recipe ? missingFields(recipe.fields, values) : [];
  const noFiles = !!recipe?.needsFiles && !picked.length;
  // When it runs, what an AI one says and its name, changed here by the person (spec 6): sent with
  // «Crear» and «Probar ahora una vez»; the proposal stays as the session wrote it until then.
  // One thing is changed at a time, in a draft of its own: «Listo» takes it, «Cancelar» and Escape drop
  // it and leave what was there (the proposal's, or an earlier change confirmed with «Listo»).
  type Field = 'name' | 'when' | 'what';
  const [editing, setEditing] = useState<Field | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [schedule, setSchedule] = useState<string | null>(null);
  const [prompt, setPrompt] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState('');
  // The picker's answer while open: null while what it shows cannot be saved (no day, not a schedule).
  const [scheduleDraft, setScheduleDraft] = useState<string | null>(d.schedule);
  const [promptDraft, setPromptDraft] = useState('');
  // The «Cambiar» that opened each one: the focus goes back to it on closing.
  const close = (f: Field) => { setEditing(null); setTimeout(() => document.getElementById(`pc-${item.id}-change-${f}`)?.focus(), 0); };
  const editsPrompt = d.kind === 'ai' && !ref;
  const edited = {
    ...(name !== null && name.trim() && name.trim() !== d.name ? { name: name.trim() } : {}),
    ...(schedule !== null && schedule !== d.schedule ? { schedule } : {}),
    ...(editsPrompt && prompt !== null && prompt.trim() && prompt.trim() !== d.prompt?.trim() ? { prompt: prompt.trim() } : {}),
  };
  const shownName = edited.name ?? d.name;
  const shownSchedule = edited.schedule ?? d.schedule;
  const shownPrompt = edited.prompt ?? d.prompt;
  // An open editor is closed before «Crear»: what it holds counts only once «Listo» takes it.
  const blocked = editing !== null;
  const open = (f: Field) => {
    if (f === 'name') setNameDraft(shownName);
    if (f === 'when') setScheduleDraft(shownSchedule);
    if (f === 'what') setPromptDraft(shownPrompt ?? '');
    setEditing(f);
  };
  const takeName = () => { if (!nameDraft.trim()) return; setName(nameDraft); close('name'); };
  const takePrompt = () => { if (!promptDraft.trim()) return; setPrompt(promptDraft); close('what'); };
  // Escape closes the editor only: nothing behind it (a panel, the page) closes too.
  const escape = (e: KeyboardEvent, f: Field) => { if (e.key !== 'Escape') return; e.preventDefault(); e.stopPropagation(); close(f); };
  const changeLink = (f: Field, label: Key) => live && (
    <Button id={`pc-${item.id}-change-${f}`} variant="link" class="proposal-change" type="button" ariaLabel={tr(label)} disabled={blocked} onClick={() => open(f)}>{tr('routines.proposal.change')}</Button>
  );
  const choice = (): AcceptChoice => {
    // Sent only when picked here or said by the proposal: a change says nothing, and keeps its routine's.
    const said = picked_ ?? d.notify;
    const base = { ...(noGit ? { ...run.send, where: 'main' as const } : run.send), ...(said ? { notify: said } : {}), ...edited };
    return ref ? { ...base, recipe: { values, attachments: picked, ...(indications.trim() ? { indications: indications.trim() } : {}) } } : base;
  };
  const create = async () => {
    if (ref) { setTried(true); if (missing.length || noFiles) return; }
    try { const r = await api.acceptProposal(item.id, choice()); showToast(tr('routines.proposal.created'), undefined); go('routines', `r-${r.id}`); } catch (e) { failed(e); }
  };
  // «Probar ahora una vez»: in the «Automatizar» tab of the session that proposed it, as the tab tries;
  // a session without the tab is not offered it (the card says where to try it instead).
  const owner = proposal ? sessionById(proposal.sessionId) : undefined;
  const canTry = !!owner && automationAvailable(owner) && owner.status === 'open';
  const [trying, setTrying] = useState(false);
  const tryOnce = async () => {
    // A second click while the first goes would start a second trial.
    if (trying) return;
    setTrying(true);
    // The tab's own refusals in the tab's words; the card's (bypass, place, assistant) in its own.
    const tabs = (code: string) => code.startsWith('automation-') || ['proposal-gone', 'draft-moved', 'trial-busy', 'module_disabled'].includes(code);
    try { await tryInTab(); } catch (e) { if (e instanceof ApiError && tabs(e.message)) showToast(automateWords(e)); else failed(e); } finally { setTrying(false); }
  };
  const tryInTab = async () => {
    const send = (replace: boolean) => launchWithTrust((folderTrust) => api.tryProposal(item.id, { ...choice(), ...(replace ? { replace: true } : {}), ...(folderTrust ? { folderTrust } : {}) }));
    let made: Awaited<ReturnType<typeof send>>;
    try { made = await send(false); } catch (e) {
      const open = e instanceof ApiError && e.status === 409 && e.message === 'draft-open' ? e.body as { mine?: string; theirs?: string } | null : null;
      if (!open) throw e;
      // «Cancelar» leaves it all as it was: the proposal waits here, the other draft stays.
      const yes = await confirmed({
        title: tr('builder.automate.replaceTitle'),
        body: tr('builder.automate.replaceBody', { mine: open.mine ?? '', theirs: open.theirs ?? shownName }),
        action: tr('builder.automate.replace'),
      });
      if (!yes) return;
      made = await send(true);
    }
    if (!made) return;
    const { sessionId } = made;
    const view = await api.automation(sessionId).catch(() => null);
    if (view) takeServerDraft(view);
    automationAsked.value = { ...automationAsked.value, [sessionId]: true };
    openAutomateTab(sessionId);
  };
  const bypass = run.mode === 'bypassPermissions';
  const modeLabel = tr(`modes.${run.mode}`);
  const whereText = (w: 'main' | 'worktree') => tr(w === 'main' ? 'routines.whereMain' : 'routines.whereWorktree');
  const wherePill = noWorktrees ? tr('routines.whereFolder') : noGit ? <span class="meta">{tr('routines.whereNoGit')}</span> : live ? (
    <Pill label={whereText(run.where)} icon="git-branch" menuCls="where-menu" open={menu === 'where'} onToggle={toggle('where')}>
      {(['main', 'worktree'] as const).map((w) => (
        <button key={w} type="button" role="menuitemradio" aria-checked={run.where === w} class="menu-item mode-item" onClick={() => { run.setWhere(w); setMenu(null); }}>
          <span class="mode-text"><span class="mode-name">{whereText(w)}</span><span class="mode-help">{tr(w === 'main' ? 'routines.whereMainHelp' : 'routines.whereWorktreeHelp')}</span></span>
          {run.where === w && <DesignIcon name="check" size={14} class="tick" />}
        </button>
      ))}
    </Pill>
  ) : <span>{whereText(run.where)}</span>;
  return (
    <div class="panel proposal" data-proposal-id={item.id} tabIndex={-1} role="group" aria-label={shownName}>
      <div class="proposal-head">
        {editing === 'name' && live ? (
          <span class="proposal-edit-line">
            <Input class="proposal-name-input" aria-label={tr('routines.proposal.nameLabel')} maxLength={200} value={nameDraft} autoFocus
              onInput={(e) => setNameDraft((e.target as HTMLInputElement).value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); takeName(); } else escape(e, 'name'); }} />
            <Button size="sm" type="button" disabled={!nameDraft.trim()} onClick={takeName}>{tr('routines.proposal.done')}</Button>
            <Button variant="ghost" size="sm" type="button" onClick={() => close('name')}>{tr('routines.editForm.cancel')}</Button>
          </span>
        ) : (
          <span class="proposal-name">{shownName}{changeLink('name', 'routines.proposal.changeName')}</span>
        )}
        {edited.name && <StatusBadge>{tr('routines.proposal.yours')}</StatusBadge>}
        <span class="cat">{tr(d.kind === 'ai' ? 'routines.cls.ai' : 'routines.cls.script')}</span>
        {project && <span class="meta">{project.name}</span>}
        {d.replaces && <StatusBadge tone="accent">{tr('routines.proposal.replaces', { name: replaces?.name ?? d.replaces.slice(0, 8) })}</StatusBadge>}
        {moveTo && <StatusBadge tone="accent">{tr('routines.proposal.moves', { project: projects.value.find((p) => p.path === moveTo)?.name ?? moveTo })}</StatusBadge>}
        {stale?.state === 'exists' && <StatusBadge tone="amber">{tr(stale.existing?.by === 'work' ? 'routines.proposal.existsShortWork' : 'routines.proposal.existsShortName')}</StatusBadge>}
        {stale?.state === 'applied' && <StatusBadge tone="green">{tr('routines.proposal.applied')}</StatusBadge>}
      </div>
      <dl class="proposal-grid">
        <dt>{tr('routines.when')}</dt>
        <dd>
          {editing === 'when' && live ? (
            <div class="proposal-edit" onKeyDown={(e) => escape(e as unknown as KeyboardEvent, 'when')}>
              <SchedulePicker value={shownSchedule} onChange={setScheduleDraft} idPrefix={`pc-${item.id}-when`} />
              <div class="actions">
                <Button size="sm" type="button" disabled={scheduleDraft === null} onClick={() => { setSchedule(scheduleDraft); close('when'); }}>{tr('routines.proposal.done')}</Button>
                <Button variant="ghost" size="sm" type="button" onClick={() => close('when')}>{tr('routines.editForm.cancel')}</Button>
              </div>
            </div>
          ) : (
            <>
              {scheduleText(shownSchedule, tr)}
              {/* The first run the server worked out is the proposal's: a schedule changed here shows its own in the picker. */}
              {first !== null && !edited.schedule && <> · {tr('routines.proposal.first', { when: when(lang, first) })}</>}
              {edited.schedule && <> <StatusBadge>{tr('routines.proposal.yours')}</StatusBadge></>}
              {live && <> {changeLink('when', 'routines.proposal.changeWhen')}</>}
            </>
          )}
        </dd>
        {ref ? <><dt>{tr('recipes.run.recipe')}</dt><dd>{recipe?.title ?? ref.name} <code class="code-chip">{recipe?.invocation ?? `/battuta:${ref.name}`}</code></dd></>
          : d.kind === 'ai' ? <><dt>{tr('routines.what')}</dt><dd>
            {editing === 'what' && live ? (
              <div class="proposal-edit">
                <TextArea class="proposal-prompt" rows={4} aria-label={tr('routines.what')} value={promptDraft} autoFocus onInput={(e) => setPromptDraft((e.target as HTMLTextAreaElement).value)}
                  onKeyDown={(e) => escape(e, 'what')} />
                <div class="actions">
                  <Button size="sm" type="button" disabled={!promptDraft.trim()} onClick={takePrompt}>{tr('routines.proposal.done')}</Button>
                  <Button variant="ghost" size="sm" type="button" onClick={() => close('what')}>{tr('routines.editForm.cancel')}</Button>
                </div>
              </div>
            ) : (
              <><span class="pre">{shownPrompt}</span>{edited.prompt && <> <StatusBadge>{tr('routines.proposal.yours')}</StatusBadge></>}
                {live && <> {changeLink('what', 'routines.proposal.changeWhat')}</>}</>
            )}
          </dd></> : <><dt>{tr('routines.proposal.command')}</dt><dd><code class="code-chip">{commandLine(d.command ?? [])}</code></dd></>}
        {d.kind === 'ai' && (
          <>
            <dt>{tr('routines.modelPerms')}</dt>
            <dd class="proposal-pills">
              {live ? (
                <>
                  {!!appState.value?.opencode?.on && appState.value?.claudeCode?.on !== false && <AssistantPill value={run.assistant} open={menu === 'assistant'} onToggle={toggle('assistant')} labelId={`proposal-${item.id}-assistant`} onPick={(a) => { run.pickAssistant(a); setMenu(null); }} />}
                  <Pill label={<ModelText text={modelButtonLabel(run.model, labelOf(run.model), run.effortOk, run.assistant)} />} menuCls="model-menu" open={menu === 'model'} onToggle={toggle('model')}>
                    <ModelMenu value={run.model} assistant={run.assistant} onPick={(ref) => { run.setModel(ref); setMenu(null); }} onAssistantChooses={() => { run.setModel(null); setMenu(null); }}
                      effort={<EffortPicker routine choice={run.choice} assistant={run.assistant} effort={run.effortOk} onEffort={(x) => run.setEffort(x)} />} />
                  </Pill>
                  <Pill label={<><DesignIcon name={MODE_ICON[run.mode] ?? 'hand'} size={14} />{modeLabel}</>} cls={bypass ? 'danger' : undefined} menuCls="mode-menu" open={menu === 'mode'} onToggle={toggle('mode')}>
                    <ModeMenu routine assistant={run.assistant} mode={run.mode} choice={run.choice}
                      onMode={(m) => { run.setMode(m as RoutineMode); setMenu(null); }} />
                  </Pill>
                </>
              ) : (
                <span class={bypass ? 'bad-text' : undefined}><ModelText text={modelButtonLabel(run.model, labelOf(run.model), run.effortOk, run.assistant)} /> · {modeLabel}</span>
              )}
            </dd>
          </>
        )}
        <dt>{tr('routines.where')}</dt>
        <dd class="proposal-pills">{wherePill}{d.kind === 'script' && <span class="meta">{tr('routines.noShell')}</span>}</dd>
        <dt>{tr('routines.proposal.ifFails')}</dt><dd>{tr('routines.proposal.ifFailsText')}</dd>
        <dt>{tr('routines.notify')}</dt>
        <dd class="proposal-pills">
          {live ? (
            <span data-notify-pill>
              <Pill label={tr(notifyKey(notify))} icon="bell" cls={unusual ? 'warn' : undefined} menuCls="where-menu" title={tr('routines.notify')} open={menu === 'notify'} onToggle={toggle('notify')}>
                {(['files', 'problems', 'always'] as const).map((n) => (
                  <button key={n} type="button" role="menuitemradio" data-notify={n} aria-checked={notify === n} class="menu-item mode-item" onClick={() => { setNotify(n); setMenu(null); }}>
                    <span class="mode-text"><span class="mode-name">{tr(notifyKey(n))}</span></span>
                    {notify === n && <DesignIcon name="check" size={14} class="tick" />}
                  </button>
                ))}
              </Pill>
            </span>
          ) : <span>{tr(notifyKey(d.notify ?? usual))}</span>}
        </dd>
        <dt>{tr('routines.missed')}</dt><dd>{tr(d.missed === 'skip' ? 'routines.missedSkip' : 'routines.missedOnce')}</dd>
      </dl>
      {ref && live && recipe && (
        <div class="rc-form rc-routine-form">
          <RecipeFields fields={recipe.fields} values={values} onChange={setValues} missing={tried ? missing : []} idPrefix={`rp-${item.id}`} />
          <RecipeAttachments projectId={project?.id ?? null} projectName={project?.name ?? ''} files={[]} onFiles={() => {}} picked={picked} onPicked={setPicked} upload={false} required={recipe.needsFiles} bad={tried && noFiles} />
          <RecipeIndications id={`rp-${item.id}-ind`} value={indications} onChange={setIndications} />
          {tried && (missing.length > 0 || noFiles) && <span class="error" role="alert">{tr('recipes.missing', { list: [...recipe.fields.filter((f) => missing.includes(f.id)).map((f) => f.title), ...(noFiles ? [tr('recipes.attachments')] : [])].join(', ') })}</span>}
        </div>
      )}
      {ref && !live && ref.values && Object.keys(ref.values).length > 0 && <span class="meta proposal-note">{Object.entries(ref.values).map(([k, v]) => `${recipe?.fields.find((f) => f.id === k)?.title ?? k}: ${v}`).join(' · ')}</span>}
      {ref && live && recipesView.value && !recipe && <span class="proposal-note warn" role="note"><DesignIcon name="alert" size={14} />{tr('recipes.run.unknown')}</span>}
      {live && unusual && <span class="proposal-note warn" role="note" data-notify-note><DesignIcon name="alert" size={14} />{tr('routines.proposal.notifyUnusual', { proposed: tr(notifyKey(notify)), usual: tr(notifyKey(usual)) })}</span>}
      {d.why && <span class="meta proposal-note">{tr('routines.proposal.why', { why: d.why })}</span>}
      {d.kind === 'script' && d.sends && <span class="proposal-note warn" role="note"><DesignIcon name="alert" size={14} />{tr('routines.proposal.sends')}</span>}
      {d.kind === 'script' && !d.sends && d.tested && <span class="meta proposal-note"><DesignIcon name="check" size={13} />{tr('routines.proposal.tested', { what: d.tested })}</span>}
      {live && d.kind === 'ai' && !ref && <span class="meta proposal-note">{tr(canTry ? 'routines.proposal.aiUntested' : 'routines.proposal.tryInRoutines')}</span>}
      {live && bypass && !defaults.value.allowBypass && <span class="error">{tr('routines.proposal.bypassOff')}</span>}
      {live && blocked && <p id={`pc-${item.id}-wait`} class="meta">{tr('routines.proposal.finishEdit')}</p>}
      {live && stale?.state === 'partial' && <span class="proposal-note" role="note">{tr('routines.proposal.partial', { list: missingWords.join(', ') })}</span>}
      {live ? (obsolete ? (
        <div class="actions">
          <Button variant="primary" type="button" onClick={() => void api.discardProposal(item.id).catch(failed)}>{tr('routines.proposal.discard')}</Button>
          <span class="spacer" />
          <Button variant="ghost" type="button" disabled={blocked} ariaDescribedby={blocked ? `pc-${item.id}-wait` : undefined} onClick={() => void create()}>{tr(d.replaces ? 'routines.proposal.applyAnyway' : 'routines.proposal.createAnyway')}</Button>
        </div>
      ) : (
        <div class="actions">
          <Button variant="primary" type="button" disabled={blocked} ariaDescribedby={blocked ? `pc-${item.id}-wait` : undefined} onClick={() => void create()}>{tr(d.replaces ? (stale?.state === 'partial' ? 'routines.proposal.applyMissing' : 'routines.proposal.apply') : 'routines.proposal.create')}</Button>
          {d.kind === 'ai' && !ref && canTry && <Button type="button" disabled={blocked || trying} ariaDescribedby={blocked ? `pc-${item.id}-wait` : undefined} onClick={() => void tryOnce()}>{tr('routines.proposal.try')}</Button>}
          <span class="meta">{tr('routines.proposal.orAsk')}</span>
          <span class="spacer" />
          <Button variant="ghost" type="button" onClick={() => void api.discardProposal(item.id).catch(failed)}>{tr('routines.proposal.discard')}</Button>
        </div>
      )) : (
        <div class="actions">
          {!unknown && <StatusBadge tone={item.status === 'created' || madeInTab ? 'green' : 'neutral'}>{tr(item.status === 'created' || madeInTab ? 'routines.proposal.created' : item.status === 'discarded' ? 'routines.proposal.discarded' : inTab ? 'routines.proposal.inTab' : 'routines.proposal.gone')}</StatusBadge>}
          {item.status === 'created' && <Button variant="link" type="button" onClick={() => go('routines')}>{tr('routines.proposal.see')}</Button>}
        </div>
      )}
    </div>
  );
}
