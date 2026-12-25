import { useEffect, useRef, useState } from 'preact/hooks';
import { t, appState } from '../store.ts';
import { Button, Field, Input, SegmentedControl, Select, TextArea } from '../design/primitives.tsx';
import { isOn } from '../modules.ts';
import { recipesView, loadRecipes } from '../recipes.ts';
import { SchedulePicker } from './SchedulePicker.tsx';
import { RecipeFields, RecipeAttachments, RecipeIndications, missingFields, type Picked } from './RecipeForm.tsx';
import { Pill, AssistantPill } from './Pill.tsx';
import { ModelMenu, ModeMenu, EffortPicker, modelButtonLabel } from './ModelPicker.tsx';
import { ModelText } from './ModelText.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { choiceOf, labelOf, MODE_ICON, effortToSend } from '../models.ts';
import { defaultRoutineMode, formAssistant, offeredRecipes, recipeKeyOf, recipeOfDraft, type RoutineFormChange, type RoutineFormDraft, type RoutineFormField } from '../builder/form-model.ts';
import { catalog } from '../catalog.ts';
import { WorktreeTrustNote } from './RepoTrust.tsx';
import { notifyKey, commandLine } from '../routines.ts';
import { optionLabel } from '../../../src/shared/recipes.ts';
import { FieldNote, fieldA11y } from '../builder/form-note.tsx';
import { formProjects } from '../builder/ProjectPick.tsx';
import type { ProjectView, RoutineMode } from '../../../src/shared/api.ts';
import { DEFAULT_ASSISTANT, type AssistantId } from '../../../src/shared/assistants.ts';

/**
 * A routine's form (spec 6), the same for «Nueva rutina» and the builder: what it does (a text, a
 * recipe with its values, or a script's order, read only), when, how it says so and how it runs.
 * `locked` disables the whole group while the assistant answers, and `lockedNote` names the notice
 * that says why (the caller draws it, outside the fieldset, so it is not disabled with it).
 * `changed` marks the fields the assistant filled (`bd-new`), and whoever edits or sends clears it.
 */

/** What only the AI changes, as a short list (a change by hand, 4B). */
function VistaValueList({ values }: { values: string[] }) {
  return <ul class="rn-hand-values">{values.map((v, i) => <li key={i}>{v}</li>)}</ul>;
}

export function RoutineForm({ draft, onChange, locked = false, lockedNote, changed = [], git = null, tried = false, errors, label, compact = false, hand, changes, projects }: {
  draft: RoutineFormDraft;
  onChange: (patch: RoutineFormChange) => void;
  locked?: boolean;
  /** The id of the notice that explains the lock; it stays outside this fieldset. */
  lockedNote?: string;
  changed?: readonly RoutineFormField[];
  /** Whether the project is a git repository; null while it is being read, as before. */
  git?: boolean | null;
  /** Something was tried: what is missing is said in red, as in «Nueva rutina». */
  tried?: boolean;
  /** Why each field stops «Crear»/«Guardar», in its own words; the focus goes to the first one. */
  errors?: Partial<Record<RoutineFormField, string>>;
  /** The group's name for a reader; «Nueva rutina» when the caller does not say. */
  label?: string;
  /**
   * The session's panel: the «Sesión» tab's flat sections, «Cuándo» one dropdown that starts
   * unchosen, the notice in one line and «Cómo corre» with «Si está apagado» folded; no numbered cards.
   */
  compact?: boolean;
  /**
   * A change by hand (4B): the kind, the project, the recipe and its values, the attachments and the
   * command are read, never changed here; what only the AI can change says so and offers its door.
   */
  hand?: { onAi: () => void };
  /** The saved routine this form changes: its own assistant, not the first ready, when none is chosen. */
  changes?: { assistant?: AssistantId | undefined; projectPath?: string } | undefined;
  /**
   * The projects a saved routine may move to (spec 6), in the session's panel: its «Proyecto» field.
   * A new routine has none here: it is made in the session's project.
   */
  projects?: ProjectView[] | undefined;
}) {
  const tr = t.value;
  const [menu, setMenu] = useState<'assistant' | 'model' | 'mode' | null>(null);
  // The schedule picker keeps its own state; a change that comes from outside (a proposal) remounts it.
  const [picker, setPicker] = useState(draft.schedule);
  const [pickerKey, setPickerKey] = useState(0);
  const emitted = useRef(draft.schedule);
  useEffect(() => {
    if (draft.schedule !== emitted.current) { emitted.current = draft.schedule; setPicker(draft.schedule); setPickerKey((k) => k + 1); }
  }, [draft.schedule]);
  // The picker hands back its value on mount too: only a real change goes to the caller.
  const onSchedule = (cron: string | null) => {
    const v = cron ?? '';
    if (v === emitted.current) return;
    emitted.current = v;
    setPicker(v);
    onChange({ schedule: v });
  };
  const recipesOn = isOn('recipes');
  // A script is shown, never chosen here.
  const kind: 'text' | 'recipe' | 'script' = draft.kind === 'script' ? 'script' : hand ? (draft.kind === 'recipe' ? 'recipe' : 'text') : recipesOn ? draft.kind : 'text';
  useEffect(() => { if (recipesOn && !recipesView.value) void loadRecipes().catch(() => {}); }, [recipesOn]);
  const project = formProjects().find((p) => p.path === draft.projectPath);
  const offered = offeredRecipes();
  const recipe = recipeOfDraft(draft, offered);
  const missing = kind === 'recipe' && recipe ? missingFields(recipe.fields, draft.values) : [];
  const noFiles = kind === 'recipe' && !!recipe?.needsFiles && !draft.attachments.length;
  // Which assistant runs it, as the server takes it (`formAssistant`).
  const ready_ = appState.value?.ready ?? [];
  const sent = formAssistant(draft.assistant, ready_, changes);
  const assistant = sent ?? DEFAULT_ASSISTANT;
  const bothOn = !!appState.value?.opencode?.on && appState.value?.claudeCode?.on !== false;
  // What only the AI changes (4B): said, with its door; never offered here.
  const handNote = hand ? (
    <p class="meta rn-hand-note">
      {tr('automate.edit.onlyByAi')}{' '}
      <Button variant="link" type="button" onClick={hand.onAi}>{tr('automate.canvas.editWithAi')}</Button>
    </p>
  ) : null;
  const handRecipe = hand && kind === 'recipe' ? (
    <div class="rn-hand" tabIndex={-1}>
      <p>{recipe?.title ?? draft.recipe} {recipe && <code class="code-chip">{recipe.invocation}</code>}</p>
      {recipe?.description && <p class="meta">{recipe.description}</p>}
      {recipe && recipe.fields.length > 0 && (
        <VistaValueList values={recipe.fields.map((f) => `${f.title}: ${optionLabel(f, draft.values[f.id] ?? '') || '—'}`)} />
      )}
      {draft.attachments.length > 0 && <p class="mono">{draft.attachments.map((a) => `${a.path}${a.folder ? '/' : ''}`).join(', ')}</p>}
      {draft.indications && <p class="meta">{draft.indications}</p>}
      {handNote}
    </div>
  ) : null;
  const choiceModel = assistant === 'claude-code' || draft.model ? choiceOf(draft.model, assistant) : null;
  const mode_ = (draft.permissionMode ?? defaultRoutineMode(draft.model)) as RoutineMode;
  // Not chosen and the models not known yet: the mode it will run with is the model's, unknown for
  // now. The summary says none rather than guess one that would change by itself when they arrive (U8).
  const modeKnown = !!draft.permissionMode || catalog.value.models.length > 0;
  const effortOk = effortToSend(choiceModel, draft.effort, assistant);
  // The help of «Pregunta antes», once for the wide form and the compact one.
  const asksHelp = mode_ === 'default' ? (
    <span class="meta">
      {tr('routines.new.asksHelp')}{' '}
      <Button variant="link" type="button" onClick={() => onChange({ permissionMode: 'acceptEdits' })}>{tr('modes.acceptEdits')}</Button>
    </span>
  ) : null;
  const worktreeOffered = isOn('worktrees') && git !== false;
  const isNew = (f: RoutineFormField) => changed.includes(f);
  // Wide, a field the assistant filled has a line around it; compact, a tint (`bd-new-field`). Both say it in words.
  const newCls = compact ? ' bd-new-field' : ' bd-new';
  const mark = (f: RoutineFormField, cls: string) => `${cls}${isNew(f) ? newCls : ''}`;
  const changedWord = tr(compact ? 'builder.fieldNew' : 'builder.fieldChanged');
  const tag = (f: RoutineFormField) => (isNew(f) ? <span class="meta bd-new-tag">{changedWord}</span> : null);
  const bad = (f: RoutineFormField) => !!errors?.[f];
  const note = (f: RoutineFormField) => <FieldNote id={`rn-${f}-note`} show={bad(f)}>{errors?.[f]}</FieldNote>;
  const recipeChanged = (['values', 'attachments', 'indications'] as const).some(isNew);
  const runChanged = (['model', 'effort', 'permissionMode', 'where', 'assistant'] as const).some(isNew);
  const runFields = ['model', 'effort', 'permissionMode', 'assistant'] as const;
  const runBad = runFields.some(bad) || bad('where');
  const runNotes = [...runFields, 'where' as const].filter(bad).map((f) => `rn-${f}-note`).join(' ');
  if (compact) {
    // The session's panel (spec 6, piece 2): the sections of «Sesión» (a small title, thin rows),
    // «Cuándo» one dropdown that starts unchosen, the notice one line, and how it runs folded with
    // «Si está apagado» in one line that opens. What the assistant filled is tinted; the draft's head
    // names those fields, and a reader hears it with each label.
    const said = (f: RoutineFormField) => (isNew(f) ? <span class="sr-only"> ({changedWord})</span> : null);
    const foldChanged = runChanged || isNew('missed');
    const foldBad = runBad || bad('missed');
    const foldNotes = [runNotes, bad('missed') ? 'rn-missed-note' : ''].filter(Boolean).join(' ');
    const model = modelButtonLabel(draft.model, labelOf(draft.model), effortOk, assistant);
    return (
      <fieldset class="rn-fields rn-compact" disabled={locked} aria-label={label ?? tr('routines.new.title')} aria-describedby={lockedNote}>
        <section aria-labelledby="rn-what">
          <div class="ctx-title"><h2 class="h2" id="rn-what">{tr('routines.new.what')}</h2></div>
          <Field id="rn-name" class={mark('name', '')} label={<>{tr('routines.editForm.name')}{said('name')}</>} error={errors?.name}>
            <Input required maxLength={200} value={draft.name} placeholder={tr('routines.new.namePlaceholder')} onInput={(e) => onChange({ name: (e.target as HTMLInputElement).value })} />
          </Field>
          {projects && (
            // Another project moves the same routine there; its attachments were the old project's.
            <Field id="rn-project" class={mark('projectPath', '')} label={<>{tr('routines.settings.project')}{said('projectPath')}</>} error={errors?.projectPath}
              hint={changes?.projectPath && draft.projectPath !== changes.projectPath ? tr('routines.proposal.moves', { project: projects.find((p) => p.path === draft.projectPath)?.name ?? draft.projectPath }) : undefined}>
              <Select value={draft.projectPath} onChange={(e) => onChange({ projectPath: (e.target as HTMLSelectElement).value, attachments: [] })}>
                {projects.map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}
                {!projects.some((p) => p.path === draft.projectPath) && <option value={draft.projectPath}>{draft.projectPath}</option>}
              </Select>
            </Field>
          )}
          {kind === 'script' ? (
            <div class="rn-script">
              <span class="rc-label">{tr('builder.command')}</span>
              <pre class="mono rn-command" tabIndex={-1} data-invalid={bad('command') ? 'true' : undefined} aria-describedby={bad('command') ? 'rn-command-note' : undefined}>{draft.command?.length ? commandLine(draft.command) : '—'}</pre>
              {note('command')}
              {draft.sends
                ? <p class="proposal-note warn" role="note">{tr('routines.proposal.sends')}</p>
                : draft.tested ? <p class="meta proposal-note">{tr('routines.proposal.tested', { what: draft.tested })}</p> : null}
              {handNote}
            </div>
          ) : (
            // How the field is filled is chosen under its label: instructions or a recipe.
            <div class={mark(kind === 'text' ? 'prompt' : 'recipe', 'rn-what-box')}>
              {recipesOn && !hand && (
                <SegmentedControl
                  label={tr('routines.new.what')}
                  value={kind === 'recipe' ? 'recipe' : 'text'}
                  size={compact ? 'sm' : 'md'}
                  onChange={(k) => onChange({ kind: k })}
                  class={mark('kind', 'rn-kind')}
                  options={[
                    { value: 'text', label: tr('routines.new.kindText') },
                    { value: 'recipe', label: tr('routines.new.kindRecipe') },
                  ]}
                />
              )}
              {kind === 'text' ? (
                <Field id="rn-prompt" label={<>{tr('routines.new.promptLabel')}{said('prompt')}{said('kind')}</>} error={errors?.prompt}>
                  <TextArea class="rt-edit-prompt" rows={4} required value={draft.prompt} placeholder={tr('routines.new.promptPlaceholder')} onInput={(e) => onChange({ prompt: (e.target as HTMLTextAreaElement).value })} />
                </Field>
              ) : hand ? handRecipe : (
                <Field id="rn-recipe" label={<>{tr('recipes.run.recipe')}{said('recipe')}{said('kind')}</>} error={errors?.recipe}>
                  <Select value={recipe ? recipeKeyOf(recipe) : draft.recipe} onChange={(e) => onChange({ recipe: (e.target as HTMLSelectElement).value, values: {}, attachments: [], indications: '' })}>
                    <option value="">{tr('routines.new.pickRecipe')}</option>
                    {offered.map((r) => <option key={recipeKeyOf(r)} value={recipeKeyOf(r)}>{r.title}</option>)}
                  </Select>
                </Field>
              )}
            </div>
          )}
          {kind === 'recipe' && recipe && !hand && (
            <div class={`rt-edit-recipe${recipeChanged ? newCls : ''}`} tabIndex={-1} data-invalid={bad('values') ? 'true' : undefined} aria-describedby={bad('values') ? 'rn-values-note' : undefined}>
              <span class="meta">{recipe.description}{recipeChanged && <span class="sr-only"> ({changedWord})</span>}</span>
              <RecipeFields fields={recipe.fields} values={draft.values} onChange={(v) => onChange({ values: v })} missing={tried ? missing : []} idPrefix="rn-rc" />
              <RecipeAttachments projectId={project?.id ?? null} projectName={project?.name ?? ''} files={[]} onFiles={() => {}} picked={draft.attachments as Picked[]} onPicked={(p) => onChange({ attachments: p })} upload={false} required={recipe.needsFiles} bad={tried && noFiles} />
              <RecipeIndications id="rn-ind" value={draft.indications} onChange={(v) => onChange({ indications: v })} />
              {note('values')}
            </div>
          )}
        </section>

        <section class={mark('schedule', 'rn-when')} aria-labelledby="rn-when">
          <div class="ctx-title"><h2 class="h2" id="rn-when">{tr('routines.when')}{said('schedule')}</h2></div>
          <SchedulePicker key={pickerKey} value={picker} onChange={onSchedule} idPrefix="rn-sched" hideLegend compact labelledBy="rn-when"
            invalid={bad('schedule')} describedBy="rn-schedule-note" />
          {note('schedule')}
        </section>

        <section class={mark('notify', 'rn-notice')} aria-labelledby="rn-notify">
          <div class="ctx-title"><h2 class="h2" id="rn-notify">{tr('routines.notify')}{said('notify')}</h2></div>
          <Field id="rn-notify-compact" hideLabel label={tr('routines.notify')} error={errors?.notify}>
            <Select value={draft.notify} onChange={(e) => onChange({ notify: (e.target as HTMLSelectElement).value as 'problems' | 'files' | 'always' })}>
              {(['problems', 'files', 'always'] as const).map((n) => <option key={n} value={n}>{tr(notifyKey(n))}</option>)}
            </Select>
          </Field>
        </section>

        <details class={`rn-how rn-how-compact${foldChanged ? newCls : ''}`} open={foldBad || undefined}>
          <summary aria-describedby={foldNotes || undefined}>
            <DesignIcon name="chevron-right" size={11} class="rn-how-chev" />
            <span class="rn-how-text">
              <span class="rn-how-label">{tr('routines.new.howRunsLabel')}{foldChanged && <span class="sr-only"> ({changedWord})</span>}</span>
              <span class="meta rn-how-sum">{model}{modeKnown ? ` · ${tr(`modes.${mode_}`)}` : ''}</span>
            </span>
          </summary>
          <div class="rn-how-body">
            <div class="rn-pills-wrap" tabIndex={-1} data-invalid={runFields.some(bad) ? 'true' : undefined} aria-describedby={runNotes || undefined}>
              <div class="proposal-pills rn-pills">
                {bothOn && <AssistantPill value={assistant} open={menu === 'assistant'} onToggle={(o) => setMenu(o ? 'assistant' : null)} labelId="rn-assistant" onPick={(a) => { setMenu(null); onChange({ assistant: a, model: null, effort: null }); }} />}
                <Pill label={<ModelText text={model} />} name={`${tr('routines.model')}: ${model}`} menuCls="model-menu" open={menu === 'model'} onToggle={(o) => setMenu(o ? 'model' : null)}>
                  <ModelMenu value={draft.model} assistant={assistant} onPick={(ref) => { setMenu(null); onChange({ model: ref, effort: effortToSend(choiceOf(ref, assistant), draft.effort, assistant) }); }}
                    effort={<EffortPicker routine choice={choiceModel} assistant={assistant} effort={effortOk} onEffort={(x) => onChange({ effort: x })} />}
                    {...(assistant !== 'claude-code' && appState.value?.opencode?.freeModels ? { onAssistantChooses: () => { setMenu(null); onChange({ model: null, effort: null }); } } : {})} />
                </Pill>
                <Pill label={<><DesignIcon name={MODE_ICON[mode_] ?? 'hand'} size={14} />{tr(`modes.${mode_}`)}</>} name={`${tr('routines.perms')}: ${tr(`modes.${mode_}`)}`} cls={mode_ === 'bypassPermissions' ? 'danger' : undefined} menuCls="mode-menu" open={menu === 'mode'} onToggle={(o) => setMenu(o ? 'mode' : null)}>
                  <ModeMenu routine mode={mode_} choice={choiceModel}
                    onMode={(m) => { setMenu(null); onChange({ permissionMode: m }); }} />
                </Pill>
                {asksHelp}
              </div>
              {note('model')}{note('effort')}{note('permissionMode')}{note('assistant')}
            </div>
            <Field id="rn-missed-compact" class={mark('missed', '')} label={<>{tr('routines.missed')}{said('missed')}</>} error={errors?.missed}>
              <Select value={draft.missed} onChange={(e) => onChange({ missed: (e.target as HTMLSelectElement).value as 'once' | 'skip' })}>
                {(['once', 'skip'] as const).map((m) => <option key={m} value={m}>{tr(m === 'once' ? 'routines.missedOnce' : 'routines.missedSkip')}</option>)}
              </Select>
            </Field>
            {worktreeOffered ? (
              <Field id="rn-where-compact" class={mark('where', '')} label={<>{tr('routines.where')}{said('where')}</>} error={errors?.where}>
                <Select value={draft.where} onChange={(e) => onChange({ where: (e.target as HTMLSelectElement).value as 'main' | 'worktree' })}>
                  {(['main', 'worktree'] as const).map((w) => <option key={w} value={w}>{tr(w === 'main' ? 'routines.whereMain' : 'routines.whereWorktree')}</option>)}
                </Select>
              </Field>
            ) : <p class="meta">{tr(isOn('worktrees') ? 'routines.whereNoGit' : 'routines.whereFolder')}</p>}
            {note('where')}
            <WorktreeTrustNote projectPath={draft.projectPath} on={worktreeOffered && draft.where === 'worktree'} />
          </div>
        </details>
      </fieldset>
    );
  }
  return (
    <fieldset class="rn-fields" disabled={locked} aria-label={label ?? tr('routines.new.title')} aria-describedby={lockedNote}>
      <section class="panel rn-step" aria-labelledby="rn-what">
        <h2 class="h2" id="rn-what"><span class="rn-n" aria-hidden="true">1</span>{tr('routines.new.what')}</h2>
        <div class="rn-row">
          <Field id="rn-name" class={mark('name', '')} label={<>{tr('routines.editForm.name')}{tag('name')}</>} error={errors?.name}>
            <Input required maxLength={200} value={draft.name} placeholder={tr('routines.new.namePlaceholder')} onInput={(e) => onChange({ name: (e.target as HTMLInputElement).value })} />
          </Field>
        </div>
        {recipesOn && !hand && kind !== 'script' && (
          <SegmentedControl
            label={tr('routines.new.what')}
            value={kind === 'recipe' ? 'recipe' : 'text'}
            size={compact ? 'sm' : 'md'}
            onChange={(k) => onChange({ kind: k })}
            class={mark('kind', 'rn-kind')}
            options={[
              { value: 'text', label: tr('routines.new.kindText') },
              { value: 'recipe', label: tr('routines.new.kindRecipe') },
            ]}
          />
        )}
        {tag('kind')}
        {kind === 'script' ? (
          <div class="rn-script">
            <span class="rc-label">{tr('builder.command')}</span>
            <pre class="mono rn-command" tabIndex={-1} data-invalid={bad('command') ? 'true' : undefined} aria-describedby={bad('command') ? 'rn-command-note' : undefined}>{draft.command?.length ? commandLine(draft.command) : '—'}</pre>
            {note('command')}
            {draft.sends
              ? <p class="proposal-note warn" role="note">{tr('routines.proposal.sends')}</p>
              : draft.tested ? <p class="meta proposal-note">{tr('routines.proposal.tested', { what: draft.tested })}</p> : null}
            {handNote}
          </div>
        ) : kind === 'text' ? (
          <Field id="rn-prompt" class={mark('prompt', '')} label={<>{tr('routines.new.promptLabel')}{tag('prompt')}</>} error={errors?.prompt}>
            <TextArea class="rt-edit-prompt" rows={5} required value={draft.prompt} placeholder={tr('routines.new.promptPlaceholder')} onInput={(e) => onChange({ prompt: (e.target as HTMLTextAreaElement).value })} />
          </Field>
        ) : hand ? handRecipe : (
          <>
            <Field id="rn-recipe" class={mark('recipe', '')} label={<>{tr('recipes.run.recipe')}{tag('recipe')}</>} error={errors?.recipe}>
              <Select value={recipe ? recipeKeyOf(recipe) : draft.recipe} onChange={(e) => onChange({ recipe: (e.target as HTMLSelectElement).value, values: {}, attachments: [], indications: '' })}>
                <option value="">{tr('routines.new.pickRecipe')}</option>
                {offered.map((r) => <option key={recipeKeyOf(r)} value={recipeKeyOf(r)}>{r.title}</option>)}
              </Select>
            </Field>
            {recipe && (
              <div class={`rt-edit-recipe${recipeChanged ? ' bd-new' : ''}`} tabIndex={-1} data-invalid={bad('values') ? 'true' : undefined} aria-describedby={bad('values') ? 'rn-values-note' : undefined}>
                <span class="meta">{recipe.description}</span>
                {recipeChanged && <span class="meta bd-new-tag">{tr('builder.fieldChanged')}</span>}
                <RecipeFields fields={recipe.fields} values={draft.values} onChange={(v) => onChange({ values: v })} missing={tried ? missing : []} idPrefix="rn-rc" />
                <RecipeAttachments projectId={project?.id ?? null} projectName={project?.name ?? ''} files={[]} onFiles={() => {}} picked={draft.attachments as Picked[]} onPicked={(p) => onChange({ attachments: p })} upload={false} required={recipe.needsFiles} bad={tried && noFiles} />
                <RecipeIndications id="rn-ind" value={draft.indications} onChange={(v) => onChange({ indications: v })} />
                {note('values')}
              </div>
            )}
          </>
        )}
      </section>

      <section class={mark('schedule', 'panel rn-step')} aria-labelledby="rn-when">
        <h2 class="h2" id="rn-when"><span class="rn-n" aria-hidden="true">2</span>{tr('routines.when')}{tag('schedule')}</h2>
        <div tabIndex={-1} data-invalid={bad('schedule') ? 'true' : undefined} aria-describedby={bad('schedule') ? 'rn-schedule-note' : undefined}>
          <SchedulePicker key={pickerKey} value={picker} onChange={onSchedule} idPrefix="rn-sched" hideLegend />
          {note('schedule')}
        </div>
      </section>

      <section class="panel rn-step" aria-labelledby="rn-notify">
        <h2 class="h2" id="rn-notify"><span class="rn-n" aria-hidden="true">3</span>{tr('routines.new.notifyStep')}</h2>
        <fieldset class={mark('notify', 'rn-choice')} aria-describedby={bad('notify') ? 'rn-notify-note' : undefined}>
          <legend class="rc-label">{tr('routines.notify')}{tag('notify')}</legend>
          {(['problems', 'files', 'always'] as const).map((n) => (
            <label key={n} class={`rn-card${draft.notify === n ? ' on' : ''}`}>
              <input type="radio" name="rn-notify" checked={draft.notify === n} aria-invalid={bad('notify') ? true : undefined} aria-describedby={bad('notify') ? 'rn-notify-note' : undefined} onChange={() => onChange({ notify: n })} />
              <span>{tr(notifyKey(n))}</span>
            </label>
          ))}
        </fieldset>
        {note('notify')}
        <fieldset class={mark('missed', 'rn-choice')} aria-describedby={bad('missed') ? 'rn-missed-note' : undefined}>
          <legend class="rc-label">{tr('routines.missed')}{tag('missed')}</legend>
          {(['once', 'skip'] as const).map((m) => (
            <label key={m} class={`rn-card${draft.missed === m ? ' on' : ''}`}>
              <input type="radio" name="rn-missed" checked={draft.missed === m} aria-invalid={bad('missed') ? true : undefined} aria-describedby={bad('missed') ? 'rn-missed-note' : undefined} onChange={() => onChange({ missed: m })} />
              <span>{tr(m === 'once' ? 'routines.missedOnce' : 'routines.missedSkip')}</span>
            </label>
          ))}
        </fieldset>
        {note('missed')}
        <details class={`rn-how${runChanged ? ' bd-new' : ''}`} open={runBad || undefined}>
          <summary aria-describedby={runNotes || undefined}><DesignIcon name="chevron-right" size={11} class="rn-how-chev" />{tr('routines.new.howRuns', { model: modelButtonLabel(draft.model, labelOf(draft.model), effortOk, assistant), mode: tr(`modes.${mode_}`) })}{runChanged && <span class="meta bd-new-tag">{tr('builder.fieldChanged')}</span>}</summary>
          <div class="rn-pills-wrap" tabIndex={-1} data-invalid={runFields.some(bad) ? 'true' : undefined} aria-describedby={runNotes || undefined}>
            <div class="proposal-pills rn-pills">
              {bothOn && <AssistantPill value={assistant} open={menu === 'assistant'} onToggle={(o) => setMenu(o ? 'assistant' : null)} labelId="rn-assistant" onPick={(a) => { setMenu(null); onChange({ assistant: a, model: null, effort: null }); }} />}
              <Pill label={<ModelText text={modelButtonLabel(draft.model, labelOf(draft.model), effortOk, assistant)} />} name={`${tr('routines.model')}: ${modelButtonLabel(draft.model, labelOf(draft.model), effortOk, assistant)}`} menuCls="model-menu" open={menu === 'model'} onToggle={(o) => setMenu(o ? 'model' : null)}>
                <ModelMenu value={draft.model} assistant={assistant} onPick={(ref) => { setMenu(null); onChange({ model: ref, effort: effortToSend(choiceOf(ref, assistant), draft.effort, assistant) }); }}
                    effort={<EffortPicker routine choice={choiceModel} assistant={assistant} effort={effortOk} onEffort={(x) => onChange({ effort: x })} />}
                  {...(assistant !== 'claude-code' && appState.value?.opencode?.freeModels ? { onAssistantChooses: () => { setMenu(null); onChange({ model: null, effort: null }); } } : {})} />
              </Pill>
              <Pill label={<><DesignIcon name={MODE_ICON[mode_] ?? 'hand'} size={14} />{tr(`modes.${mode_}`)}</>} name={`${tr('routines.perms')}: ${tr(`modes.${mode_}`)}`} cls={mode_ === 'bypassPermissions' ? 'danger' : undefined} menuCls="mode-menu" open={menu === 'mode'} onToggle={(o) => setMenu(o ? 'mode' : null)}>
                <ModeMenu routine mode={mode_} choice={choiceModel}
                  onMode={(m) => { setMenu(null); onChange({ permissionMode: m }); }} />
              </Pill>
              {asksHelp}
            </div>
            {note('model')}{note('effort')}{note('permissionMode')}{note('assistant')}
          </div>
          {worktreeOffered ? (
            <fieldset class={mark('where', 'rn-choice')} aria-describedby={bad('where') ? 'rn-where-note' : undefined}>
              <legend class="rc-label">{tr('routines.where')}{tag('where')}</legend>
              {(['main', 'worktree'] as const).map((w) => (
                <label key={w} class={`rn-card${draft.where === w ? ' on' : ''}`}>
                  <input type="radio" name="rn-where" checked={draft.where === w} aria-invalid={bad('where') ? true : undefined} aria-describedby={bad('where') ? 'rn-where-note' : undefined} onChange={() => onChange({ where: w })} />
                  <span>{tr(w === 'main' ? 'routines.whereMain' : 'routines.whereWorktree')}</span>
                </label>
              ))}
            </fieldset>
          ) : <p class="meta">{tr(isOn('worktrees') ? 'routines.whereNoGit' : 'routines.whereFolder')}</p>}
          {note('where')}
          <WorktreeTrustNote projectPath={draft.projectPath} on={worktreeOffered && draft.where === 'worktree'} />
        </details>
      </section>
    </fieldset>
  );
}
