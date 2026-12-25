import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { t, go, routeId, routeQuery } from '../../store.ts';
import { api, ApiError } from '../../api.ts';
import { projects } from '../../sessions.ts';
import { routinesView, loadRoutines, scheduleText, serverZone } from '../../routines.ts';
import { showToast } from '../../toast.ts';
import { Button, DetailHeader, Field, GroupHeading, Input, Select, useMedia } from '../../design/primitives.tsx';
import { NARROW_QUERY } from '../../design/layout.ts';
import type { RoutineTemplateView } from '../../../../src/shared/api.ts';
import { KIT_LAYER } from '../../../../src/shared/recipes.ts';
import { RecipeFields } from '../../components/RecipeForm.tsx';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { recipePrefill, recipeProject, recipesView, loadRecipes } from '../../recipes.ts';
import { useKeptForm } from '../../automate-kept.ts';
import { RunFacts } from '../../builder/RunFacts.tsx';
import { isOn } from '../../modules.ts';
import { groupInfoLabel } from '../automate-head.tsx';

/**
 * An included routine's address in Rutinas, `#/routines/tpl-<id>` (`?own=1` for «Hacer mi copia»):
 * its form is the detail beside the list, never inside the narrow column.
 */
const AT = 'tpl-';
const offered = (): RoutineTemplateView[] => (isOn('recipes') ? routinesView.value.templates ?? [] : []);
/** The included routine the address names, if it is one of those offered. */
export const templateAtAddress = (): RoutineTemplateView | null => offered().find((x) => `${AT}${x.id}` === routeId.value) ?? null;
const ownAtAddress = (): boolean => routeQuery.value.get('own') === '1';
const openTemplate = (id: string, own: boolean) => go('routines', `${AT}${id}`, undefined, { project: routeQuery.value.get('project'), own: own ? '1' : null });
/** The list's button of one, which takes the focus back when its form closes. */
const buttonId = (id: string, own: boolean) => `rt-${AT}${id}-${own ? 'copy' : 'use'}`;

/**
 * The form took the focus with it when it closed: it goes to the button of the list that opens it, or
 * to the name of the routine it made. Only a lost focus is moved: a row pressed meanwhile keeps its own.
 * On a phone the form hid the list, so nothing else was pressed: always.
 */
export function useTemplateFocus(open: RoutineTemplateView | null): void {
  const own = ownAtAddress();
  const last = useRef<string | null>(null);
  const narrow = useMedia(NARROW_QUERY);
  useEffect(() => {
    if (open) { last.current = buttonId(open.id, own); return; }
    const button = last.current;
    last.current = null;
    if (!button || (!narrow && document.activeElement !== document.body)) return;
    const title = document.querySelector<HTMLElement>('.rt-screen .ds-md-detail .ds-detail-title');
    if (title) title.tabIndex = -1;
    (title ?? document.getElementById(button))?.focus();
  }, [open?.id, own]);
}

/** A template's schedule at the time of the form, null while the time is not one (the server writes the same). */
function scheduleAt(x: RoutineTemplateView, time: string): string | null {
  const m = /^(\d{2}):(\d{2})$/.exec(time);
  return m ? [Number(m[2]), Number(m[1]), ...x.schedule.split(' ').slice(2)].join(' ') : null;
}

/** An included routine in the detail: what it does, its form and what to know before creating it. */
export function TemplateDetail({ x }: { x: RoutineTemplateView }): VNode {
  const tr = t.value;
  const own = ownAtAddress();
  const project = routeQuery.value.get('project');
  return (
    <div class="rt-detail2">
      <DetailHeader title={tr(`routines.templates.${x.id}.title` as Key)} meta={tr('routines.templates.title')} />
      <p class="meta">{tr(`routines.templates.${x.id}.line` as Key)}</p>
      <TemplateForm key={`${x.id}-${own}`} x={x} own={own} onClose={() => go('routines', undefined, undefined, { project })} />
    </div>
  );
}

/**
 * «Crear» on a template: the project (the list's, else the demo one first, if there is one), the time and the
 * recipe's fields, with what the routine will be like. Nothing is made before «Crear»; Escape or
 * «Cancelar» closes it.
 */
function TemplateForm({ x, own, onClose }: { x: RoutineTemplateView; own: boolean; onClose: () => void }) {
  const tr = t.value;
  const list = projects.value.filter((p) => p.exists && !p.hidden && !p.deleted).sort((a, b) => Number(!!b.demo) - Number(!!a.demo) || b.lastActivity - a.lastActivity);
  // The project of the address (the list's filter), as the box; what was filled comes back after trying it.
  const wanted = routeQuery.value.get('project');
  const form = useKeptForm(`tpl-${x.id}`, () => ({ path: '', time: x.time, values: {} as Record<string, string> }));
  const { time, values } = form.value;
  const path = (list.find((p) => p.path === form.value.path) ?? list.find((p) => p.id === wanted) ?? list[0])?.path ?? '';
  // With its project, so it never comes back in another one.
  const fill = (patch: Partial<typeof form.value>) => form.change({ path, ...patch });
  const cancel = () => { form.drop(); onClose(); };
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
      // Read first: its address names a row that is already in the list, so the form gives way to it.
      await loadRoutines().catch(() => {});
      form.drop();
      go('routines', `r-${r.routine.id}`);
    } catch (err) {
      const code = err instanceof ApiError ? err.message : '';
      setError(code === 'name-taken' ? tr('routines.templates.nameTaken') : code === 'forbidden' ? tr('routines.templates.forbidden') : code === 'assistant-model' ? tr('routines.templates.noModel') : tr('routines.templates.failed', { detail: code }));
    } finally { setBusy(false); }
  };
  // Once before it is a routine: its recipe's own form, filled with what is here; there it is launched.
  const tryNow = () => {
    recipeProject.value = path;
    recipePrefill.value = { name: x.recipe, values, picked: [] };
    go('recipes', x.recipe);
  };
  if (!list.length) return <p class="meta" role="status">{tr('routines.templates.noProject')}</p>;
  return (
    <form class="rt-template-form" aria-label={tr('routines.templates.formTitle', { name })} onSubmit={(e) => void submit(e)}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); cancel(); } }}>
      <Field label={tr('routines.templates.project')}>
        <Select ref={first} value={path} onChange={(e) => fill({ path: (e.target as HTMLSelectElement).value })}>
          {list.map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}
        </Select>
      </Field>
      <Field label={tr('routines.templates.time')}>
        <Input type="time" required value={time} aria-describedby={zone ? `${idp}-zone` : undefined} onInput={(e) => fill({ time: (e.target as HTMLInputElement).value })} />
      </Field>
      {zone && <span id={`${idp}-zone`} class="meta">{tr('routines.serverTime', { zone })}</span>}
      <RecipeFields fields={recipe?.fields ?? []} values={values} onChange={(v) => fill({ values: v })} idPrefix={idp} />
      <RunFacts schedule={scheduleAt(x, time)} spends="ai" missed="once" tryIt={recipe?.canLaunch
        ? <>{tr('routines.facts.tryTemplate')} <Button variant="link" size="sm" onClick={tryNow}>{tr('routines.facts.tryTemplateGo')}</Button></>
        : tr('routines.facts.tryAfter')} />
      {own && <p class="meta">{tr('routines.templates.withCopy')}</p>}
      {error && <p class="error" role="alert">{error}</p>}
      <div class="actions">
        <Button type="submit" variant="primary" size="sm" disabled={busy || !path || !time}>{tr('routines.templates.create')}</Button>
        <Button size="sm" onClick={cancel}>{tr('routines.templates.cancel')}</Button>
      </div>
    </form>
  );
}

/** «Incluidas en Battuta»: the routine templates, with Recetas on; each opens its form beside the list. */
export function Templates() {
  const tr = t.value;
  const list = offered();
  const open = templateAtAddress();
  const own = ownAtAddress();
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
          <div key={x.id} class={`rt-template${on ? ' is-open' : ''}`}>
            <div class="rt-template-head">
              <span class="rt-template-text">
                <span class="rt-card-name">{name}</span>
                <span class="meta">{tr(`routines.templates.${x.id}.line` as Key)}</span>
                <span class="meta">{scheduleText(x.schedule, tr)}</span>
              </span>
              <span class="actions">
                <Button size="sm" id={buttonId(x.id, false)} ariaPressed={on && !own} ariaLabel={tr('routines.templates.useLabel', { name })} onClick={() => openTemplate(x.id, false)}>{tr('routines.templates.use')}</Button>
                <Button size="sm" id={buttonId(x.id, true)} ariaPressed={on && own} ariaLabel={tr('routines.templates.copyLabel', { name })} onClick={() => openTemplate(x.id, true)}>{tr('routines.templates.copy')}</Button>
              </span>
            </div>
          </div>
        );
      })}
    </section>
  );
}
