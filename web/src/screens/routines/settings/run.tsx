import { useEffect, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { t, appState, repoCreated } from '../../../store.ts';
import { api } from '../../../api.ts';
import { projects } from '../../../sessions.ts';
import { Pill } from '../../../components/Pill.tsx';
import { ModelMenu, ModeMenu, EffortPicker } from '../../../components/ModelPicker.tsx';
import { choiceOf, MODE_ICON, effortToSend } from '../../../models.ts';
import { isOn } from '../../../modules.ts';
import { DesignIcon } from '../../../design/Icon.tsx';
import { assistantOff } from '../../../assistants.ts';
import { savedAssistant } from '../../../../../src/shared/assistants.ts';
import type { RoutineMode, RoutineView } from '../../../../../src/shared/api.ts';
import type { RoutineChange } from './save.ts';

type Save = (change: RoutineChange, before: RoutineChange) => Promise<unknown>;

/** The model and its effort of a routine's runs, saved at once; `save` puts the version it read. */
export function RoutineModelPill({ r, label, name, save, disabled = false }: {
  r: RoutineView; label: ComponentChildren; name: string; save: Save; disabled?: boolean;
}) {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const assistant = savedAssistant(r.assistant);
  const model = r.model ?? null;
  const effort = r.effort ?? null;
  const mode = r.permissionMode ?? 'default';
  // The model its runs use: another assistant's with none chosen is that assistant's pick, never Claude's default.
  const choice = !model && assistant !== 'claude-code' ? null : choiceOf(model, assistant);
  const pick = (ref: string | null) => {
    setOpen(false);
    if (ref === model) return;
    // The effort stays if the new model takes it; else it goes back to the model's own. A model without
    // Auto cannot keep it: the runs go back to asking (Manual), as a new routine with that model would.
    const next = choiceOf(ref, assistant);
    const keeps = effortToSend(next, effort, assistant);
    const noAuto = mode === 'auto' && ref !== null && next !== null && !next.auto;
    void save(
      { model: ref, effort: keeps ? effort : null, ...(noAuto ? { permissionMode: 'default' as const } : {}) },
      { model, effort, ...(noAuto ? { permissionMode: mode } : {}) },
    );
  };
  // Its assistant turned off: nothing of its to pick here; «Usar OpenCode» in the header moves it.
  if (assistantOff(r)) return <span>{label}</span>;
  return (
    <Pill label={label} name={name} menuCls="model-menu" open={open} onToggle={setOpen} disabled={disabled}>
      <ModelMenu value={model} assistant={assistant} onPick={(ref) => pick(ref)}
        {...(assistant !== 'claude-code' && appState.value?.opencode?.freeModels ? { onAssistantChooses: () => pick(null) } : {})}
        effort={<EffortPicker routine choice={choice} assistant={assistant} effort={effortToSend(choice, effort, assistant)}
          onEffort={(x) => { if (x !== effort) void save({ effort: x as RoutineChange['effort'] }, { effort }); }} />} />
    </Pill>
  );
}

/** The permissions of a routine's runs, saved at once (the effort is in its model's menu). */
export function RoutineModePill({ r, save, disabled = false }: { r: RoutineView; save: Save; disabled?: boolean }) {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const mode = r.permissionMode ?? 'default';
  const bypass = mode === 'bypassPermissions';
  // The model its runs use: another assistant's with none chosen is that assistant's pick, never Claude's default.
  const assistant = savedAssistant(r.assistant);
  const choice = !r.model && assistant !== 'claude-code' ? null : choiceOf(r.model ?? null, assistant);
  return (
    <Pill label={<><DesignIcon name={MODE_ICON[mode] ?? 'hand'} size={14} />{tr(`modes.${mode}`)}</>} name={`${tr('routines.perms')}: ${tr(`modes.${mode}`)}`} cls={bypass ? 'danger' : undefined} menuCls="mode-menu" open={open} onToggle={setOpen} disabled={disabled}>
      <ModeMenu routine mode={mode} choice={choice} assistant={assistant}
        onMode={(m) => { setOpen(false); if (m !== mode) void save({ permissionMode: m as RoutineMode }, { permissionMode: mode }); }} />
    </Pill>
  );
}

/** Where each run works: the project's folder or a new worktree, saved at once. */
export function RoutineWherePill({ r, save, disabled = false }: { r: RoutineView; save: Save; disabled?: boolean }) {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const project = projects.value.find((p) => p.path === r.projectPath);
  const [git, setGit] = useState<boolean | null>(null);
  useEffect(() => { if (project) void api.placement(project.id).then((x) => setGit(x.git !== false), () => setGit(null)); }, [project?.id, repoCreated.value]);
  const where = r.where ?? 'main';
  const text = (w: 'main' | 'worktree') => tr(w === 'main' ? 'routines.whereMain' : 'routines.whereWorktree');
  // Nothing to choose without Worktrees or git (Worktrees off: the project's folder, said so); but a
  // routine left «en un worktree» can always go back.
  if (where === 'main' && !isOn('worktrees')) return <span>{tr('routines.whereFolder')}</span>;
  if (where === 'main' && git === false) return <span class="meta">{tr('routines.whereNoGit')}</span>;
  return (
    <Pill label={text(where)} name={`${tr('routines.where')}: ${text(where)}`} icon="git-branch" menuCls="where-menu" open={open} onToggle={setOpen} disabled={disabled}>
      {(['main', 'worktree'] as const).map((w) => (
        <button key={w} type="button" role="menuitemradio" aria-checked={where === w} class="menu-item mode-item" disabled={disabled}
          onClick={() => { setOpen(false); if (w !== where) void save({ where: w }, { where }); }}>
          <span class="mode-text"><span class="mode-name">{text(w)}</span><span class="mode-help">{tr(w === 'main' ? 'routines.whereMainHelp' : 'routines.whereWorktreeHelp')}</span></span>
          {where === w && <DesignIcon name="check" size={14} class="tick" />}
        </button>
      ))}
    </Pill>
  );
}
