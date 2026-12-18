import { useEffect, useRef } from 'preact/hooks';
import { t } from '../store.ts';
import { Button, Checkbox, Field, IconButton, Input, SegmentedControl, Select, TextArea } from '../design/primitives.tsx';
import { MAX_FIELDS, type FieldDraft, type RecipeField } from '../../../src/shared/recipes.ts';
import { MAX_DESCRIPTION, validSkillName } from '../../../src/shared/skill-format.ts';

/**
 * The form of a skill or a recipe of «Tuya» (spec 6): Skill / Receta, what it does, a recipe's fields
 * (each keeps its id once saved), files and instructions. The editor (`RecipeEditor`) holds its state,
 * loads and saves it; a session's «Automatizar» tab will hold another one. Nothing here saves.
 */

/** One field as the form holds it: its id once saved (never changed), and its options with stable values. */
export interface FieldState {
  key: number;
  id?: string;
  title: string;
  description: string;
  type: 'text' | 'list';
  options: { value?: string; label: string }[];
  required: boolean;
}
export interface SkillFormState {
  kind: 'skill' | 'recipe';
  name: string;
  title: string;
  description: string;
  instructions: string;
  fields: FieldState[];
  needsFiles: boolean;
  modelMayUse: boolean;
}
let nextKey = 1;
export const blankField = (): FieldState => ({ key: nextKey++, title: '', description: '', type: 'text', options: [], required: true });
/** A saved field as the form holds it. */
export const fieldStateOf = (d: FieldDraft): FieldState => ({
  key: nextKey++, id: d.id, title: d.title, description: d.description ?? '', type: d.options ? 'list' : 'text',
  options: (d.options ?? []).map((o) => (typeof o === 'string' ? { value: o, label: o } : { value: o.value, label: o.label })), required: d.required !== false,
});
/** A name from a title: lower case, letters and digits, single hyphens (the Agent Skills standard). */
export const nameOf = (title: string) => title.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '');
/** A new field's id, from its title, one of a kind; kept for good once saved (routines keep values by it). */
function idFor(title: string, taken: Set<string>): string {
  const base = (nameOf(title).replace(/-/g, '_') || 'dato').replace(/^[^a-z]+/, '');
  let id = (base ? base : 'dato').slice(0, 36);
  if (!/^[a-z]/.test(id)) id = `d_${id}`;
  for (let n = 2; taken.has(id); n++) id = `${id.replace(/_\d+$/, '')}_${n}`;
  return id;
}
/** The fields as the server takes them. `used`: the ids the piece had when opened (never lent to a new field). */
export function draftsOf(fields: FieldState[], used: string[] = []): FieldDraft[] {
  // The ids in use, and those the piece had when opened: a field taken away never lends its id to a
  // new one (routines keep values by it).
  const taken = new Set([...used, ...fields.flatMap((f) => (f.id ? [f.id] : []))]);
  return fields.map((f) => {
    const id = f.id ?? idFor(f.title, taken);
    taken.add(id);
    const options = f.type === 'list' ? f.options.filter((o) => o.label.trim()).map((o) => ({ value: (o.value ?? o.label).trim(), label: o.label.trim() })) : undefined;
    return { id, title: f.title.trim(), ...(f.description.trim() ? { description: f.description.trim() } : {}), ...(options ? { options } : {}), ...(f.required ? {} : { required: false }) };
  });
}
/** A field as the recipe's form shows it (the preview, a trial's sample). */
export const viewField = (d: FieldDraft): RecipeField => {
  const opts = d.options?.map((o) => (typeof o === 'string' ? { value: o, label: o } : o));
  return { id: d.id, title: d.title || '—', ...(d.description ? { description: d.description } : {}), ...(opts ? { options: opts.map((o) => o.value), optionLabels: opts.map((o) => o.label) } : {}), required: d.required !== false };
};

export function SkillForm({ form: f, onChange: set, onKind, name, nameFixed, kindFixed = false, onName, drafts, recipesOn, tried, serverErrors, sameNameElsewhere = false, autoFocus = false }: {
  form: SkillFormState;
  onChange: (x: Partial<SkillFormState>) => void;
  /** Skill / Receta: the holder decides what follows (a name taken from the title, for one). */
  onKind: (kind: SkillFormState['kind']) => void;
  /** The name as shown: it follows the title while creating, until the person writes one. */
  name: string;
  /** A saved piece's name never changes. */
  nameFixed: boolean;
  /** A change made in a session's «Automatizar» tab keeps the piece's kind (the editor turns one into the other). */
  kindFixed?: boolean;
  onName: (name: string) => void;
  /** The recipe's fields as the server will take them (their ids). */
  drafts: FieldDraft[];
  recipesOn: boolean;
  tried: boolean;
  serverErrors: Record<string, string>;
  /** Another layer has a skill with this name (a project's or Claude Code's): yours wins, and it is said. */
  sameNameElsewhere?: boolean;
  autoFocus?: boolean;
}) {
  const tr = t.value;
  const isRecipe = f.kind === 'recipe';
  const area = useRef<HTMLTextAreaElement>(null);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => { if (autoFocus) first.current?.focus(); }, []);
  const unused = isRecipe ? drafts.filter((d) => d.title && !f.instructions.includes(d.title)) : [];
  const insertField = (title: string) => {
    const el = area.current;
    const at = el?.selectionStart ?? f.instructions.length;
    set({ instructions: `${f.instructions.slice(0, at)}${title}${f.instructions.slice(at)}` });
    requestAnimationFrame(() => { el?.focus(); el?.setSelectionRange(at + title.length, at + title.length); });
  };
  const moveField = (i: number, by: -1 | 1) => { const list = [...f.fields]; const [x] = list.splice(i, 1); list.splice(i + by, 0, x!); set({ fields: list }); };
  const setField = (i: number, x: Partial<FieldState>) => set({ fields: f.fields.map((v, j) => (j === i ? { ...v, ...x } : v)) });
  const kindOptions = [
    { value: 'recipe' as const, label: tr('recipes.editor.kindRecipe'), disabled: !recipesOn || (kindFixed && f.kind !== 'recipe') },
    { value: 'skill' as const, label: tr('recipes.editor.kindSkill'), disabled: kindFixed && f.kind !== 'skill' },
  ];
  return (
    <>
      <SegmentedControl
        label={tr('recipes.editor.kind')}
        value={f.kind}
        onChange={onKind}
        class="re-kind"
        options={kindOptions}
      />
      <span class="meta">{tr(isRecipe ? 'recipes.editor.kindRecipeHelp' : 'recipes.editor.kindSkillHelp')}</span>

      <section class="panel rn-step" aria-labelledby="re-what">
        <h2 class="h2" id="re-what"><span class="rn-n" aria-hidden="true">1</span>{tr('recipes.editor.what')}</h2>
        <div class="rn-row">
          {isRecipe && (
            <Field id="re-title" label={tr('recipes.editor.title')} error={serverErrors.title}>
              <Input ref={first} maxLength={120} value={f.title} placeholder={tr('recipes.editor.titlePlaceholder')} onInput={(e) => set({ title: (e.target as HTMLInputElement).value })} />
            </Field>
          )}
          <Field id="re-name" label={tr('recipes.editor.name')} error={serverErrors.name} hint={nameFixed ? tr('recipes.editor.nameFixed') : tr('recipes.editor.nameHelp', { name: name || '…' })}>
            <Input ref={isRecipe ? undefined : first} class="mono" maxLength={64} value={name} readOnly={nameFixed} onInput={(e) => onName((e.target as HTMLInputElement).value)} />
          </Field>
        </div>
        {sameNameElsewhere && <p class="proposal-note warn" role="note">{tr('recipes.editor.sameNameElsewhere')}</p>}
        <Field id="re-desc" label={<>{tr('recipes.editor.description')} <span class="meta">{f.description.trim().length} / {MAX_DESCRIPTION}</span></>}
          error={tried && !f.description.trim() ? tr('recipes.editor.err.noDescription') : tried && f.description.trim().length > MAX_DESCRIPTION ? tr('recipes.editor.err.longDescription') : undefined}
          hint={tr('recipes.editor.descriptionHelp')}>
          <TextArea rows={3} value={f.description} placeholder={tr('recipes.editor.descriptionPlaceholder')} onInput={(e) => set({ description: (e.target as HTMLTextAreaElement).value })} />
        </Field>
      </section>

      {isRecipe && (
        <section class="panel rn-step" aria-labelledby="re-fields">
          <h2 class="h2" id="re-fields"><span class="rn-n" aria-hidden="true">2</span>{tr('recipes.editor.fields')}</h2>
          <span class="meta">{tr('recipes.editor.fieldsHelp')}</span>
          {f.fields.map((x, i) => (
            <Field group key={x.key} class="re-row" label={x.title.trim() || tr('recipes.editor.fieldN', { n: i + 1 })}>
              <div class="rn-row">
                <Field id={`re-field-${i}-title`} label={tr('recipes.editor.fieldTitle')} error={serverErrors[`field-${i}`] ?? (tried && !x.title.trim() ? tr('recipes.editor.err.badFieldTitle') : undefined)}>
                  <Input maxLength={120} value={x.title} onInput={(e) => setField(i, { title: (e.target as HTMLInputElement).value })} />
                </Field>
                <Field label={tr('recipes.editor.fieldType')}>
                  <Select value={x.type} onChange={(e) => setField(i, { type: (e.target as HTMLSelectElement).value as FieldState['type'] })}>
                    <option value="text">{tr('recipes.editor.typeText')}</option>
                    <option value="list">{tr('recipes.editor.typeList')}</option>
                  </Select>
                </Field>
              </div>
              <Field label={tr('recipes.editor.fieldHelp')}>
                <Input maxLength={500} value={x.description} placeholder={tr('recipes.editor.fieldHelpPlaceholder')} onInput={(e) => setField(i, { description: (e.target as HTMLInputElement).value })} />
              </Field>
              {x.type === 'list' && (
                <Field group class="re-options" label={tr('recipes.editor.options')}>
                  {x.options.map((o, k) => (
                    <span key={k} class="re-option">
                      <Input maxLength={200} value={o.label} aria-label={tr('recipes.editor.optionN', { n: k + 1 })} onInput={(e) => setField(i, { options: x.options.map((p, m) => (m === k ? { ...p, label: (e.target as HTMLInputElement).value } : p)) })} />
                      <IconButton icon="close" size="sm" label={tr('recipes.editor.removeOption', { n: k + 1 })} onClick={() => setField(i, { options: x.options.filter((_, m) => m !== k) })} />
                    </span>
                  ))}
                  <Button size="sm" type="button" onClick={() => setField(i, { options: [...x.options, { label: '' }] })}>{tr('recipes.editor.addOption')}</Button>
                </Field>
              )}
              <div class="re-field-actions">
                <label class="re-check"><Checkbox checked={x.required} onChange={() => setField(i, { required: !x.required })} />{tr('recipes.editor.required')}</label>
                <span class="spacer" />
                <IconButton icon="chevron-up" size="sm" label={tr('recipes.editor.moveUp', { n: i + 1 })} disabled={i === 0} onClick={() => moveField(i, -1)} />
                <IconButton icon="chevron-down" size="sm" label={tr('recipes.editor.moveDown', { n: i + 1 })} disabled={i === f.fields.length - 1} onClick={() => moveField(i, 1)} />
                <Button variant="ghost" size="sm" class="bad-text" type="button" onClick={() => set({ fields: f.fields.filter((_, j) => j !== i) })}>{tr('recipes.editor.removeField')}</Button>
              </div>
            </Field>
          ))}
          <div class="actions"><Button size="sm" type="button" disabled={f.fields.length>= MAX_FIELDS} onClick={() => set({ fields: [...f.fields, blankField()] })}>{tr('recipes.editor.addField')}</Button><span class="meta">{tr('recipes.editor.fieldsMax', { n: MAX_FIELDS })}</span></div>
          <label class="re-check"><Checkbox checked={f.needsFiles} onChange={() => set({ needsFiles: !f.needsFiles })} />{tr('recipes.editor.needsFiles')}</label>
          <label class="re-check"><Checkbox checked={f.modelMayUse} onChange={() => set({ modelMayUse: !f.modelMayUse })} />{tr('recipes.modelMayUse')}</label>
        </section>
      )}

      <section class="panel rn-step" aria-labelledby="re-instr">
        <h2 class="h2" id="re-instr"><span class="rn-n" aria-hidden="true">{isRecipe ? 3 : 2}</span>{tr('recipes.editor.instructions')}</h2>
        {isRecipe && drafts.some((d) => d.title) && (
          <div class="ab-examples" role="group" aria-label={tr('recipes.editor.insertField')}>
            <span class="meta">{tr('recipes.editor.insertField')}</span>
            {drafts.filter((d) => d.title).map((d) => <Button key={d.id} variant="secondary" size="sm" type="button" onClick={() => insertField(d.title)}>{d.title}</Button>)}
          </div>
        )}
        <Field id="re-instructions" hideLabel label={tr('recipes.editor.instructions')} error={serverErrors.instructions ?? (tried && !f.instructions.trim() ? tr('recipes.editor.err.emptyInstructions') : undefined)}>
          <TextArea ref={area} class="re-md mono" rows={12} value={f.instructions} placeholder={tr('recipes.editor.instructionsPlaceholder')} onInput={(e) => set({ instructions: (e.target as HTMLTextAreaElement).value })} />
        </Field>
        {unused.length > 0 && <p class="meta">{tr('recipes.editor.unused', { list: unused.map((d) => d.title).join(', ') })}</p>}
      </section>
    </>
  );
}
