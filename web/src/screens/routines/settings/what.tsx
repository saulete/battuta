import { useEffect, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { t } from '../../../store.ts';
import { isOn } from '../../../modules.ts';
import { loadRecipes, recipeOf, recipeRef, recipesView } from '../../../recipes.ts';
import { commandLine } from '../../../routines.ts';
import { editInSession } from '../../../automation.ts';
import { Button, Field, TextArea } from '../../../design/primitives.tsx';
import { optionLabel } from '../../../../../src/shared/recipes.ts';
import type { Key } from '../../../../../src/shared/i18n/t.ts';
import type { RoutineView } from '../../../../../src/shared/api.ts';
import { Facts } from '../parts.tsx';
import { useTextSetting } from './use-setting.ts';
import type { RoutineChange, SaveOptions, SaveResult } from './save.ts';

type Save = (change: RoutineChange, before: RoutineChange, o?: SaveOptions) => Promise<SaveResult>;

/** A recipe's values, files and indications, as the routine has them. */
function RecipeWhat({ r }: { r: RoutineView }) {
  const tr = t.value;
  const ref = r.recipe !== undefined ? recipeRef(r.recipe) : null;
  const recipe = ref ? recipeOf(ref, recipesView.value?.recipes) : undefined;
  useEffect(() => {
    if (ref && !recipesView.value && isOn('recipes')) void loadRecipes().catch(() => {});
  }, [ref?.layer, ref?.name]);
  if (r.recipe !== undefined && !ref) return <p class="meta">{tr('recipes.run.unknown')}</p>;
  if (!ref) return null;
  const values = Object.entries(ref.values ?? {}).map(([k, v]) => {
    const field = recipe?.fields.find((x) => x.id === k);
    return `${field?.title ?? k}: ${field ? optionLabel(field, v) : v}`;
  });
  const rows: (readonly [Key, ComponentChildren])[] = [
    ...(values.length ? [['automate.canvas.values', values.join(' · ')] as const] : []),
    ...(ref.attachments?.length ? [['recipes.run.attachments', <span class="mono">{ref.attachments.map((a) => `${a.path}${a.folder ? '/' : ''}`).join(', ')}</span>] as const] : []),
    ...(ref.indications ? [['recipes.run.indications', ref.indications] as const] : []),
  ];
  return (
    <>
      <p class="rt-settings-recipe">
        <strong>{recipe?.title ?? ref.name}</strong>{' '}
        <code class="code-chip">{recipe?.invocation ?? `/battuta:${ref.name}`}</code>
      </p>
      {recipe?.description && <p class="rt-settings-desc">{recipe.description}</p>}
      {rows.length > 0 && <Facts rows={rows} />}
    </>
  );
}

/**
 * «Qué hace»: an AI routine's instruction is a text field of its own, saved as it is typed; a script
 * or a recipe is read, because only a session changes that, and it tries it first. The ✦ button is
 * that door, for the three kinds (`editInSession`).
 */
export function WhatSection({ r, save, locked }: { r: RoutineView; save: Save; locked: boolean }) {
  const tr = t.value;
  const [opening, setOpening] = useState(false);
  const text = r.kind === 'ai' && r.recipe === undefined;
  const prompt = useTextSetting({
    routineId: r.id,
    value: r.prompt ?? '',
    field: 'prompt',
    locked: locked || !text,
    validate: (v) => (v.trim() ? null : 'automate.edit.errPrompt'),
    save,
  });
  const edit = async () => {
    if (opening) return;
    setOpening(true);
    try { await editInSession({ kind: 'routine', id: r.id, name: r.name }); } finally { setOpening(false); }
  };
  const action = (
    <div class="rt-settings-action">
      <Button size="sm" ai disabled={opening} onClick={() => void edit()}>{tr(text ? 'routines.settings.improve' : 'routines.settings.change')}</Button>
      <span class="meta">{tr(text ? 'routines.settings.promptHint' : 'routines.settings.changeHint')}</span>
    </div>
  );
  return (
    <section class="rt-settings-sec" aria-labelledby="rt-what-h">
      <h2 id="rt-what-h" class="rt-settings-h">{tr('routines.new.what')}</h2>
      {text ? (
        <>
          <Field id="rt-prompt" hideLabel label={tr('routines.new.promptLabel')} error={prompt.error ? tr(prompt.error) : undefined}>
            <TextArea class="rt-edit-prompt" rows={5} value={prompt.text} disabled={locked} onInput={(e) => prompt.onInput((e.target as HTMLTextAreaElement).value)} onBlur={prompt.onBlur} />
          </Field>
          {action}
        </>
      ) : (
        <div class="rt-settings-read">
          {r.kind === 'script'
            ? <pre class="code rt-settings-command">{commandLine(r.command ?? [])}</pre>
            : <RecipeWhat r={r} />}
          {action}
        </div>
      )}
    </section>
  );
}
