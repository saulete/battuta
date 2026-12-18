import { useEffect, useRef, useState } from 'preact/hooks';
import { t, appState, go, routeQuery } from '../store.ts';
import { Button, DetailHeader } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { projectPathOf } from '../sessions.ts';
import { showToastActions } from '../toast.ts';
import { isOn } from '../modules.ts';
import { scheduleText, notifyKey, dayTime } from '../routines.ts';
import { readRoutineDraft, saveRoutineDraft, forgetRoutineDraft, type RoutineDraftState } from '../routine-draft.ts';
import { missingFields } from '../components/RecipeForm.tsx';
import { choiceOf, effortToSend } from '../models.ts';
import type { PageRoutineDraft, PageRoutineChoice, RoutineMode } from '../../../src/shared/api.ts';
import { RoutineForm } from '../components/RoutineForm.tsx';
import { defaultRoutineMode, offeredRecipes, recipeOfDraft, type RoutineFormChange, type RoutineFormField } from '../builder/form-model.ts';
import { ProjectPick, formProjects } from '../builder/ProjectPick.tsx';
import { neededFields, fieldError, routineServerErrors } from '../builder/routine-builder.ts';
import { refusal, refusalDetail, moduleOf } from '../builder/refusal.ts';
import { focusFirstInvalid } from '../builder/form-note.tsx';
import { DEFAULT_ASSISTANT } from '../../../src/shared/assistants.ts';

/** A new routine starts on weekdays at nine: a schedule people change, never an empty one. */
const START_SCHEDULE = '0 9 * * 1-5';

/**
 * «Rellenarla yo» (spec 6, piece 3): the routine's form alone, without a session and without
 * spending. «Crear» saves what is on screen through the routines' own route; there is no trial here:
 * once created, the routine's «Lanzar ahora» runs it once. Talking about it happens in a session's
 * «Automatizar» tab. The draft stays in this browser (routine-draft.ts, version 2).
 */
export function NewRoutine() {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const list = formProjects();
  const wanted = projectPathOf(routeQuery.value.get('project'));
  const [start] = useState<RoutineDraftState>(() => readRoutineDraft('new') ?? {
    v: 2, projectPath: wanted ?? list[0]?.path ?? '', name: '', kind: 'text', prompt: '', recipe: '', values: {}, attachments: [], indications: '',
    schedule: START_SCHEDULE, notify: 'files', missed: 'once', model: null, effort: null, permissionMode: null, where: 'main', assistant: null,
  });
  const [d, setD] = useState<RoutineDraftState>(start);
  const [touched, setTouched] = useState(false);
  const [next, setNext] = useState<number[] | null>(null);
  const [tried, setTried] = useState(false);
  const [focusToken, setFocusToken] = useState(0);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  // The fields a 400 of the server names, next to them; and the paths without a place, in one line.
  const [serverErrors, setServerErrors] = useState<Partial<Record<RoutineFormField, string>>>({});
  const [generalErrors, setGeneralErrors] = useState<string[]>([]);
  const [git, setGit] = useState<boolean | null>(null);
  const pane = useRef<HTMLDivElement>(null);
  // The draft is kept as it is typed, so a reload does not lose it.
  useEffect(() => { if (touched) saveRoutineDraft(d); }, [d, touched]);
  useEffect(() => { if (focusToken) focusFirstInvalid(pane.current); }, [focusToken]);
  const recipesOn = isOn('recipes');
  const offered = offeredRecipes();
  const recipe = recipeOfDraft(d, offered);
  // The draft's project may be gone (deleted, hidden by another tab, a server volume still
  // mounting): the one asked for, else the first one, is taken.
  useEffect(() => {
    if (list.some((p) => p.path === d.projectPath) || !list[0]) return;
    const path = wanted && list.some((p) => p.path === wanted) ? wanted : list[0]!.path;
    setD((x) => ({ ...x, projectPath: path }));
  }, [list.map((p) => p.path).join('\n')]);
  const project = list.find((p) => p.path === d.projectPath);
  useEffect(() => {
    if (!project) return;
    let gone = false;
    setGit(null);
    void api.placement(project.id).then((x) => { if (!gone) setGit(x.git !== false); }, () => { if (!gone) setGit(null); });
    return () => { gone = true; };
  }, [project?.id]);
  // The next runs, worked out on the server's clock.
  useEffect(() => {
    if (!d.schedule) { setNext(null); return; }
    let gone = false;
    void api.routinePreview(d.schedule).then((p) => { if (!gone) setNext(p.valid ? p.next : null); }, () => { if (!gone) setNext(null); });
    return () => { gone = true; };
  }, [d.schedule]);

  // By hand there is no script (its order only comes from a proposal the person accepts) and no
  // recipe without Recetas: an old draft with either comes back as a text.
  const kind: 'text' | 'recipe' = recipesOn && d.kind === 'recipe' ? 'recipe' : 'text';
  const missing = kind === 'recipe' && recipe ? missingFields(recipe.fields, d.values) : [];
  const noFiles = kind === 'recipe' && !!recipe?.needsFiles && !d.attachments.length;
  const ready_ = appState.value?.ready ?? [];
  const firstReady = ready_[0];
  const sent = d.assistant && ready_.includes(d.assistant) ? d.assistant : firstReady;
  const assistant = sent ?? DEFAULT_ASSISTANT;
  const choiceModel = assistant === 'claude-code' || d.model ? choiceOf(d.model, assistant) : null;
  const mode = (d.permissionMode ?? defaultRoutineMode(d.model)) as RoutineMode;
  const effortOk = effortToSend(choiceModel, d.effort, assistant);
  const worktreeOffered = isOn('worktrees') && git !== false;
  // A project without git offers no worktree: a draft that had one goes back to its own folder.
  useEffect(() => { if (!worktreeOffered && d.where !== 'main') setD((x) => ({ ...x, where: 'main' })); }, [worktreeOffered, d.where]);
  const shown = { ...d, kind };
  const hasWhat = kind === 'text' ? !!d.prompt.trim() : !!recipe;
  const readyToCreate = !!d.projectPath && !!d.name.trim() && !!d.schedule && hasWhat;
  const errors = (): Partial<Record<RoutineFormField, string>> => {
    if (!tried) return {};
    const out: Partial<Record<RoutineFormField, string>> = {};
    for (const f of neededFields(shown, kind, !!recipe)) out[f] = fieldError(f, tr);
    return out;
  };
  const pageDraft = (): PageRoutineDraft => ({
    projectPath: d.projectPath,
    name: d.name.trim(), schedule: d.schedule,
    ...(kind === 'text' ? { prompt: d.prompt.trim() } : {
      recipe: {
        layer: recipe!.layer, name: recipe!.name,
        values: Object.fromEntries(recipe!.fields.map((f) => [f.id, d.values[f.id] ?? ''])),
        ...(d.attachments.length ? { attachments: d.attachments } : {}),
        ...(d.indications.trim() ? { indications: d.indications.trim() } : {}),
      },
    }),
  });
  const choice = (): PageRoutineChoice => ({
    notify: d.notify, missed: d.missed, where: worktreeOffered ? d.where : 'main', permissionMode: mode, ...(sent ? { assistant: sent } : {}),
    ...(d.model ? { model: d.model } : {}), ...(effortOk ? { effort: effortOk as PageRoutineChoice['effort'] } : {}),
  });
  // A 400 with fields names them: they go next to their field, and the focus goes to the first.
  const say = (e: unknown) => {
    const got = routineServerErrors(e, tr);
    if (Object.keys(got.fields).length || got.general.length) {
      setServerErrors((x) => ({ ...x, ...got.fields }));
      setGeneralErrors(got.general);
      setFocusToken((n) => n + 1);
      setFormError(null);
      return;
    }
    const code = e instanceof ApiError ? e.message : e instanceof Error ? e.message : '';
    setFormError(tr(refusal(code, { worktree: worktreeOffered && d.where === 'worktree', module: moduleOf(e), fallback: 'routines.editForm.failed' }), { detail: refusalDetail(code) }));
  };
  // «Crear»: what is on screen, through the routines' route; nothing spent. The notice offers the
  // routine, where «Lanzar ahora» runs it once.
  const create = async () => {
    setTried(true);
    if (!readyToCreate || missing.length || noFiles || busy) { setFocusToken((n) => n + 1); return; }
    setBusy(true); setFormError(null); setServerErrors({}); setGeneralErrors([]);
    try {
      const r = await api.createRoutine(pageDraft(), choice());
      forgetRoutineDraft('new');
      go('routines', `r-${r.id}`);
      showToastActions(tr('routines.new.createdRunOnce', { name: r.name }), [{ label: tr('builder.automate.view'), run: () => go('routines', `r-${r.id}`) }]);
    } catch (e) { say(e); } finally { setBusy(false); }
  };
  const reset = () => {
    forgetRoutineDraft('new');
    go('routines');
  };
  const onChange = (patch: RoutineFormChange) => {
    setTouched(true);
    setServerErrors((prev) => { const n = { ...prev }; for (const k of Object.keys(patch)) delete n[k as RoutineFormField]; return n; });
    setGeneralErrors([]);
    setD((x) => {
      const n = { ...x, ...patch };
      saveRoutineDraft(n);
      return n;
    });
  };

  if (!list.length) return <div class="rn-page"><p class="meta" role="status">{tr('routines.templates.noProject')}</p></div>;
  const whatText = kind === 'text' ? d.prompt.trim() : recipe ? recipe.title : '';
  return (
    <div class="rn-page" ref={pane}>
      <DetailHeader
        title={tr('routines.new.title')}
        meta={<span><Button variant="link" type="button" onClick={() => go('routines')}>{tr('routines.title')}</Button>{'\u00a0· '}{tr('routines.new.lead')}</span>}
      />
      <ProjectPick projects={list} value={d.projectPath} onChange={(path) => onChange({ projectPath: path, attachments: [] })} />
      <form class="rn-steps" noValidate aria-label={tr('routines.new.title')} onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <RoutineForm draft={shown} onChange={onChange} git={git} tried={tried}
          errors={tried || Object.keys(serverErrors).length ? { ...errors(), ...serverErrors } : undefined}
          label={tr('routines.new.title')} />
        {formError && <p class="error" role="alert">{formError}</p>}
        {generalErrors.length > 0 && <p class="error" role="status">{generalErrors.join(' · ')}</p>}
        {tried && (missing.length > 0 || noFiles) && recipe && <p class="error" role="alert">{tr('recipes.missing', { list: [...recipe.fields.filter((f) => missing.includes(f.id)).map((f) => f.title), ...(noFiles ? [tr('recipes.attachments')] : [])].join(', ') })}</p>}
        <div class="actions rn-actions">
          <Button variant="primary" type="submit" disabled={busy}>{tr('routines.new.create')}</Button>
          <span class="meta">{tr('routines.new.createFree')}</span>
          <span class="spacer" />
          <Button variant="ghost" type="button" onClick={reset}>{tr('routines.new.discard')}</Button>
        </div>
        <p class="meta">{tr('routines.new.draftHere')}</p>
      </form>
      <aside class="rn-side" aria-labelledby="rn-preview">
        <div class="panel rt-detail2">
          <h2 class="h2" id="rn-preview">{tr('routines.new.preview')}</h2>
          <div class="rt-head"><span class="rt-head-name">{d.name.trim() || tr('routines.new.noName')}</span><span class="cat">{tr('routines.cls.ai')}</span>{project && <span class="meta">{project.name}</span>}</div>
          <dl class="rt-facts">
            <div class="rt-fact"><dt class="meta">{tr('routines.when')}</dt><dd>{d.schedule ? scheduleText(d.schedule, tr) : '—'}</dd></div>
            <div class="rt-fact"><dt class="meta">{tr(kind === 'text' ? 'routines.what' : 'recipes.run.recipe')}</dt><dd class="rn-what-text">{whatText || '—'}</dd></div>
            <div class="rt-fact"><dt class="meta">{tr('routines.notify')}</dt><dd>{tr(notifyKey(d.notify))}</dd></div>
            <div class="rt-fact"><dt class="meta">{tr('routines.missed')}</dt><dd>{tr(d.missed === 'once' ? 'routines.missedOnce' : 'routines.missedSkip')}</dd></div>
          </dl>
          <h3 class="rc-label">{tr('routines.new.nextRuns')}</h3>
          {next?.length ? <ul class="rn-next">{next.map((n) => <li key={n}>{dayTime(lang, n, Date.now(), true)}</li>)}</ul> : <p class="meta">—</p>}
        </div>
      </aside>
    </div>
  );
}
