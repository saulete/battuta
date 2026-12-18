import { useEffect, useRef, useState } from 'preact/hooks';
import { t, go } from '../../store.ts';
import { api, ApiError } from '../../api.ts';
import { projects } from '../../sessions.ts';
import { routinesView, loadRoutines, scheduleText, serverZone } from '../../routines.ts';
import { showToast } from '../../toast.ts';
import { Button, Field, GroupHeading, Input, Select } from '../../design/primitives.tsx';
import type { RoutineTemplateView } from '../../../../src/shared/api.ts';
import { KIT_LAYER } from '../../../../src/shared/recipes.ts';
import { RecipeFields } from '../../components/RecipeForm.tsx';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { recipesView, loadRecipes } from '../../recipes.ts';
import { isOn } from '../../modules.ts';
import { groupInfoLabel } from '../automate-head.tsx';

/**
 * «Crear» on a template: the project (the demo one first, if there is one), the time and
 * the recipe's fields. Nothing is made before «Crear»; Escape or «Cancelar» closes it.
 */
function TemplateForm({ x, own, onClose }: { x: RoutineTemplateView; own: boolean; onClose: () => void }) {
  const tr = t.value;
  const list = projects.value.filter((p) => p.exists && !p.hidden && !p.deleted).sort((a, b) => Number(!!b.demo) - Number(!!a.demo) || b.lastActivity - a.lastActivity);
  const [path, setPath] = useState(list[0]?.path ?? '');
  const [time, setTime] = useState(x.time);
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const first = useRef<HTMLSelectElement>(null);
  useEffect(() => { if (!recipesView.value) void loadRecipes().catch(() => {}); first.current?.focus(); }, []);
  const recipe = recipesView.value?.recipes.find((r) => r.layer === KIT_LAYER && r.name === x.recipe);
  const name = tr(`routines.templates.${x.id}.title` as Key);
  const idp = `tpl-${x.id}`;
  // The time is the server's clock: said when it is not this page's.
  const zone = serverZone();
  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api.useTemplate(x.id, { projectPath: path, time, values, ...(own ? { own: true } : {}) });
      showToast(tr(r.reused ? 'routines.templates.reused' : 'routines.templates.created', { name: r.routine.name }));
      onClose();
      void loadRoutines().catch(() => {});
      go('routines', `r-${r.routine.id}`);
    } catch (err) {
      const code = err instanceof ApiError ? err.message : '';
      setError(code === 'name-taken' ? tr('routines.templates.nameTaken') : code === 'forbidden' ? tr('routines.templates.forbidden') : code === 'assistant-model' ? tr('routines.templates.noModel') : tr('routines.templates.failed', { detail: code }));
    } finally { setBusy(false); }
  };
  if (!list.length) return <p class="meta" role="status">{tr('routines.templates.noProject')}</p>;
  return (
    <form class="rt-template-form" aria-label={tr('routines.templates.formTitle', { name })} onSubmit={(e) => void submit(e)}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); } }}>
      <Field label={tr('routines.templates.project')}>
        <Select ref={first} value={path} onChange={(e) => setPath((e.target as HTMLSelectElement).value)}>
          {list.map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}
        </Select>
      </Field>
      <Field label={tr('routines.templates.time')}>
        <Input type="time" required value={time} aria-describedby={zone ? `${idp}-zone` : undefined} onInput={(e) => setTime((e.target as HTMLInputElement).value)} />
      </Field>
      {zone && <span id={`${idp}-zone`} class="meta">{tr('routines.serverTime', { zone })}</span>}
      <RecipeFields fields={recipe?.fields ?? []} values={values} onChange={setValues} idPrefix={idp} />
      {own && <p class="meta">{tr('routines.templates.withCopy')}</p>}
      {error && <p class="error" role="alert">{error}</p>}
      <div class="actions">
        <Button type="submit" variant="primary" size="sm" disabled={busy || !path || !time}>{tr('routines.templates.create')}</Button>
        <Button size="sm" onClick={onClose}>{tr('routines.templates.cancel')}</Button>
      </div>
    </form>
  );
}

/** «Incluidas en Battuta»: the routine templates, with Recetas on; each opens its form. */
export function Templates() {
  const tr = t.value;
  const [open, setOpen] = useState<{ id: string; own: boolean } | null>(null);
  // The button that opened the form: the focus goes back to it when the form closes.
  const opener = useRef<HTMLButtonElement | null>(null);
  const toggle = (e: Event, next: { id: string; own: boolean } | null) => { opener.current = e.currentTarget as HTMLButtonElement; setOpen(next); };
  const close = () => { setOpen(null); opener.current?.focus(); };
  const list = isOn('recipes') ? routinesView.value.templates ?? [] : [];
  if (!list.length) return null;
  return (
    <section class="rt-lgroup rt-templates" aria-labelledby="rt-templates-title">
      <GroupHeading
        id="rt-templates-title"
        label={tr('routines.templates.title')}
        count={list.length}
        info={tr('routines.templates.lead')}
        infoLabel={groupInfoLabel(tr('routines.templates.title'))}
      />
      {list.map((x) => {
        const name = tr(`routines.templates.${x.id}.title` as Key);
        const on = open?.id === x.id;
        return (
          <div key={x.id} class="rt-template">
            <div class="rt-template-head">
              <span class="rt-template-text">
                <span class="rt-card-name">{name}</span>
                <span class="meta">{tr(`routines.templates.${x.id}.line` as Key)}</span>
                <span class="meta">{scheduleText(x.schedule, tr)}</span>
              </span>
              <span class="actions">
                <Button size="sm" ariaExpanded={on && !open.own} ariaLabel={tr('routines.templates.useLabel', { name })} onClick={(e) => toggle(e, on && !open.own ? null : { id: x.id, own: false })}>{tr('routines.templates.use')}</Button>
                <Button size="sm" ariaExpanded={on && open.own} ariaLabel={tr('routines.templates.copyLabel', { name })} onClick={(e) => toggle(e, on && open.own ? null : { id: x.id, own: true })}>{tr('routines.templates.copy')}</Button>
              </span>
            </div>
            {on && <TemplateForm key={`${x.id}-${open.own}`} x={x} own={open.own} onClose={close} />}
          </div>
        );
      })}
    </section>
  );
}
