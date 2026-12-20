import { useState } from 'preact/hooks';
import { t, appState } from '../../../store.ts';
import { Field, Input, Select } from '../../../design/primitives.tsx';
import { AssistantPill } from '../../../components/Pill.tsx';
import { modelButtonLabel } from '../../../components/ModelPicker.tsx';
import { ModelText } from '../../../components/ModelText.tsx';
import { defaultFor, labelOf } from '../../../models.ts';
import { shownModelText } from '../../../model-names.ts';
import { ASSISTANT_NAMES, savedAssistant } from '../../../../../src/shared/assistants.ts';
import type { Key } from '../../../../../src/shared/i18n/t.ts';
import type { RoutineView } from '../../../../../src/shared/api.ts';
import { formProjects } from '../../../builder/ProjectPick.tsx';
import { RoutineModelPill, RoutineModePill, RoutineWherePill } from './run.tsx';
import { useSetting, useTextSetting } from './use-setting.ts';
import type { RoutineChange, SaveOptions, SaveResult } from './save.ts';

type Save = (change: RoutineChange, before: RoutineChange, o?: SaveOptions) => Promise<SaveResult>;

/**
 * «Avisos y ejecución»: when it goes to Te toca, which assistant and model run it, their permissions,
 * where it runs and its name. It is what the old Editar let change by hand; each change saves itself.
 */
export function RunSection({ r, save, locked }: { r: RoutineView; save: Save; locked: boolean }) {
  const tr = t.value;
  const [assistantOpen, setAssistantOpen] = useState(false);
  const assistant = savedAssistant(r.assistant);
  const bothOn = !!appState.value?.opencode?.on && appState.value?.claudeCode?.on !== false;
  const usesDefault = !!r.template && !r.model && (!r.assistant || r.assistant === 'claude-code' || !!defaultFor(r.assistant).model);
  const fallback = defaultFor(savedAssistant(r.assistant)).model;
  const modelText = usesDefault
    ? (fallback ? tr('routines.templates.defaultModelNamed', { model: shownModelText(fallback) }) : tr('routines.templates.defaultModel'))
    : modelButtonLabel(r.model ?? null, labelOf(r.model ?? null), r.effort ?? null, assistant);
  const mode = r.permissionMode ?? 'default';
  const [notify, pickNotify] = useSetting<RoutineView['notify']>(r.notify,
    (next, before) => save({ notify: next }, { notify: before }).then((x) => x.ok));
  // Another of the person's projects moves the same routine there (spec 6); its own stays listed even
  // when the list does not show it (a folder outside every project).
  const [projectPath, pickProject] = useSetting<string>(r.projectPath,
    (next, before) => save({ projectPath: next }, { projectPath: before }).then((x) => x.ok));
  const offered = formProjects();
  const name = useTextSetting({
    routineId: r.id,
    value: r.name,
    field: 'name',
    locked,
    validate: (v) => (v.trim() ? null : 'automate.edit.errName'),
    save,
  });
  return (
    <section class="rt-settings-sec" aria-labelledby="rt-run-h">
      <h2 id="rt-run-h" class="rt-settings-h">{tr('routines.settings.runSection')}</h2>
      <Field layout="row" id="rt-notify" label={tr('routines.notify')}>
        <Select size="sm" value={notify} disabled={locked} onChange={(e) => pickNotify((e.target as HTMLSelectElement).value as RoutineView['notify'])}>
          <option value="problems">{tr('routines.notifyProblems')}</option>
          <option value="files">{tr('routines.notifyFiles')}</option>
          <option value="always">{tr('routines.notifyAlways')}</option>
        </Select>
      </Field>
      {r.kind === 'ai' && (
        <>
          <Field layout="row" label={tr('routines.settings.assistantModel')} labelFor={false}>
            <div class="rt-settings-pills">
              {bothOn ? (
                <AssistantPill value={assistant} open={assistantOpen} onToggle={setAssistantOpen} disabled={locked}
                  onPick={(a) => {
                    setAssistantOpen(false);
                    if (a === assistant) return;
                    void save({ assistant: a, model: null, effort: null }, { assistant: r.assistant ?? null, model: r.model ?? null, effort: r.effort ?? null });
                  }} />
              ) : <span>{ASSISTANT_NAMES[assistant]}</span>}
              <RoutineModelPill r={r} save={save} disabled={locked} name={`${tr('routines.model')}: ${modelText}`}
                label={usesDefault ? <span>{modelText}</span> : <ModelText text={modelText} />} />
            </div>
          </Field>
          <Field layout="row" label={tr('routines.perms')} labelFor={false}>
            <div class="rt-mode-line">
              <RoutineModePill r={r} save={save} disabled={locked} />
              <span class={`meta${mode === 'bypassPermissions' ? ' bad-text' : ''}`}>{tr(mode === 'default' ? 'routines.permsAi' : `modeHelp.${mode}` as Key)}</span>
            </div>
          </Field>
        </>
      )}
      {/* A flow's steps and inputs belong to its project: it does not move. */}
      {r.kind !== 'flow' && (
        <Field layout="row" id="rt-project" label={tr('routines.settings.project')} hint={tr('routines.settings.projectHint')}>
          <Select size="sm" value={projectPath} disabled={locked} onChange={(e) => pickProject((e.target as HTMLSelectElement).value)}>
            {offered.map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}
            {!offered.some((p) => p.path === projectPath) && <option value={projectPath}>{projectPath}</option>}
          </Select>
        </Field>
      )}
      {/* A flow always runs in its project's folder: nothing to choose, so nothing said. */}
      {r.kind !== 'flow' && (
        <Field layout="row" label={tr('routines.where')} labelFor={false}>
          <div class="rt-settings-pills">
            <RoutineWherePill r={r} save={save} disabled={locked} />
          </div>
        </Field>
      )}
      <Field layout="row" id="rt-name" label={tr('routines.editForm.name')} error={name.error ? tr(name.error) : undefined}>
        <Input size="sm" maxLength={200} value={name.text} disabled={locked}
          onInput={(e) => name.onInput((e.target as HTMLInputElement).value)} onBlur={name.onBlur} />
      </Field>
    </section>
  );
}
