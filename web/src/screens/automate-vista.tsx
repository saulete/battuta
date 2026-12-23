import { useEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import type { Lang } from '../../../src/shared/i18n/t.ts';
import type { CloudRunView, LibraryPieceView, PieceFormView, RecipeView, RoutineView } from '../../../src/shared/api.ts';
import { optionLabel } from '../../../src/shared/recipes.ts';
import { parseSkill } from '../../../src/shared/skill-format.ts';
import { api, type CloudRoutineView } from '../api.ts';
import { appState, t } from '../store.ts';
import { projectName } from '../sessions.ts';
import { isOn } from '../modules.ts';
import { loadRecipes, recipeOf, recipeRef, recipesView } from '../recipes.ts';
import { commandLine, dayTime, notifyKey, scheduleText } from '../routines.ts';
import { cloudRunStatus, useCloudRunPage } from './CloudRun.tsx';
import { Button, PaperSheet, ReadingBody, Switch } from '../design/primitives.tsx';
import { elapsed } from '../format.ts';
import { modelButtonLabel } from '../components/ModelPicker.tsx';
import { labelOf, defaultFor } from '../models.ts';
import { shownModelText } from '../model-names.ts';
import { ASSISTANT_NAMES, savedAssistant } from '../../../src/shared/assistants.ts';

export const whereLabelKey = (where: string | null | undefined): 'routines.whereWorktree' | 'routines.whereMain' | 'routines.whereFolder' =>
  where === 'worktree' ? 'routines.whereWorktree' : isOn('worktrees') ? 'routines.whereMain' : 'routines.whereFolder';

/**
 * The Vista of a piece of Automatizar (4B): the piece as a document, with the reading pieces of
 * Entregables (`PaperSheet` + `ReadingBody`) and its Markdown rendered by the reader's own renderer.
 * Only with data that exists: a section without data is not drawn.
 */

const lang = (): Lang => appState.value?.lang ?? 'es';

/** Label and value, in interface type, inside the document. */
export function VistaFacts({ rows }: { rows: readonly (readonly [ComponentChildren, ComponentChildren])[] }): VNode {
  return (
    <dl class="ac-facts">
      {rows.map(([label, value], i) => (
        <div class="ac-fact" key={i}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Markdown as the reader of Entregables shows it: the chat's own renderer, sanitised, in its
 * `article.doc` on the sheet. Before the module lands, the text itself.
 */
export function MarkdownDoc({ text }: { text: string }): VNode {
  const [html, setHtml] = useState<string | null>(null);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    let on = true;
    setHtml(null);
    void import('../lib/markdown.ts').then((m) => {
      if (!on) return;
      setHtml(m.renderMarkdown(text));
      // Diagrams are drawn once the text is in the page, as the reader does.
      const dark = document.documentElement.dataset.theme === 'dark'
        || (document.documentElement.dataset.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
      if (ref.current) void m.renderDiagrams(ref.current, dark).catch(() => {});
    }, () => {});
    return () => { on = false; };
  }, [text]);
  if (html === null) return <p class="ac-lead">{text}</p>;
  return <article ref={ref} class="doc ac-doc-text" dangerouslySetInnerHTML={{ __html: html }} />;
}

/** How each run of a draft works, in words (spec 6): model and effort, permissions and where. */
function draftRunSettings(r: RoutineView): [string, ComponentChildren][] {
  const tr = t.value;
  const where = tr(whereLabelKey(r.where));
  if (r.kind === 'script') return [[tr('routines.perms'), tr('routines.noShell')], [tr('routines.where'), where]];
  const mode = r.permissionMode ?? 'default';
  // Another assistant than Claude Code: said, and, when it is off here, that it will not start.
  const other = r.assistant && r.assistant !== 'claude-code' ? r.assistant : null;
  const claudeOff = !other && r.kind === 'ai' && appState.value?.claudeCode?.on === false;
  const off = claudeOff || (other === 'opencode' && !appState.value?.opencode?.on);
  // A template's routine with no model of its own runs with the default of the moment.
  const usesDefault = !!r.template && !r.model && (!r.assistant || r.assistant === 'claude-code' || !!defaultFor(r.assistant).model);
  const fallback = defaultFor(savedAssistant(r.assistant)).model;
  const modelText = usesDefault
    ? (fallback ? tr('routines.templates.defaultModelNamed', { model: shownModelText(fallback) }) : tr('routines.templates.defaultModel'))
    : modelButtonLabel(r.model ?? null, labelOf(r.model ?? null), r.effort ?? null, r.assistant);
  return [
    ...(other || claudeOff ? [[tr('routines.assistant'), off ? tr('routines.assistantOff', { assistant: ASSISTANT_NAMES[other ?? 'claude-code'] }) : ASSISTANT_NAMES[other ?? 'claude-code']] as [string, ComponentChildren]] : []),
    [tr('routines.model'), r.model ? <code class="code-chip">{modelText}</code> : tr('routines.templates.defaultModel')],
    [tr('routines.perms'), mode === 'default' ? tr('routines.permsAi') : tr(`modeHelp.${mode}`)],
    [tr('routines.where'), where],
  ];
}

/**
 * The draft of a routine as a document, inside the session that is changing it: what the form holds
 * now (its order or command, its recipe and values, when it runs, its notice and how it runs).
 */
export function RoutineDraftVista({ r }: { r: RoutineView }): VNode {
  const tr = t.value;
  const l = lang();
  const ref = r.recipe !== undefined ? recipeRef(r.recipe) : null;
  const unknown = r.recipe !== undefined && !ref;
  const recipe = ref ? recipeOf(ref, recipesView.value?.recipes) : undefined;
  useEffect(() => {
    if (ref && !recipesView.value && isOn('recipes')) void loadRecipes().catch(() => {});
  }, [ref?.layer, ref?.name]);
  const next = r.next !== null ? tr('routines.nextAt', { when: scheduleText(r.schedule, tr), next: dayTime(l, r.next) }) : tr('routines.noNext', { when: scheduleText(r.schedule, tr) });
  const values = ref ? Object.entries(ref.values ?? {}).map(([k, v]) => {
    const field = recipe?.fields.find((x) => x.id === k);
    return `${field?.title ?? k}: ${field ? optionLabel(field, v) : v}`;
  }) : [];
  const settings: (readonly [ComponentChildren, ComponentChildren])[] = [
    [tr('routines.notify'), tr(notifyKey(r.notify))],
    [tr('routines.missed'), tr(r.missed === 'once' ? 'routines.missedOnce' : 'routines.missedSkip')],
    ...draftRunSettings(r),
    [tr('routines.ifFails'), tr('routines.ifFailsText')],
  ];
  return (
    <PaperSheet>
      <ReadingBody>
        <h2>{r.name}</h2>
        <p class="ac-lead">{[tr(r.kind === 'ai' ? 'routines.cls.ai' : 'routines.cls.script'), projectName(r.projectPath), scheduleText(r.schedule, tr), r.paused ? tr('routines.pausedWord') : null].filter(Boolean).join(' · ')}</p>
        <h3>{tr(r.kind === 'script' ? 'automate.canvas.command' : r.recipe !== undefined ? 'automate.canvas.recipe' : 'automate.canvas.order')}</h3>
        {r.kind === 'script' ? <pre class="code">{commandLine(r.command ?? [])}</pre>
          : unknown ? <p class="meta">{tr('recipes.run.unknown')}</p>
            : ref ? (
              <>
                <p>{recipe?.title ?? ref.name} <code class="code-chip">{recipe?.invocation ?? `/battuta:${ref.name}`}</code></p>
                {(values.length > 0 || !!ref.attachments?.length || !!ref.indications) && (
                  <VistaFacts rows={[
                    ...(values.length ? [[tr('automate.canvas.values'), values.join(' · ')] as const] : []),
                    ...(ref.attachments?.length ? [[tr('recipes.run.attachments'), <span class="mono">{ref.attachments.map((a) => `${a.path}${a.folder ? '/' : ''}`).join(', ')}</span>] as const] : []),
                    ...(ref.indications ? [[tr('recipes.run.indications'), ref.indications] as const] : []),
                  ]} />
                )}
              </>
            ) : <p class="ac-order">{r.prompt}</p>}
        <h3>{tr('automate.canvas.when')}</h3>
        <p>{next}</p>
        <h3>{tr('automate.canvas.settings')}</h3>
        <VistaFacts rows={settings} />
      </ReadingBody>
    </PaperSheet>
  );
}

const cloudWhen = (c: CloudRoutineView): string => {
  const tr = t.value;
  return c.schedule ? scheduleText(c.schedule, tr) : c.runOnceAt ? tr('cloud.once', { when: dayTime(lang(), c.runOnceAt) }) : '—';
};

/** A cloud routine (Claude Code's): what Battuta knows of it; its runs, in their own tab. */
export function CloudVista({ c }: { c: CloudRoutineView }): VNode {
  const tr = t.value;
  const l = lang();
  // As Battuta last read them (a GET); reading them again is a click, in the runs tab.
  const [saved, setSaved] = useState<{ at: number; runs: CloudRunView[] } | null>(null);
  useEffect(() => {
    let on = true;
    void api.cloudSavedRuns(c.id).then((s) => { if (on) setSaved(s); }, () => {});
    return () => { on = false; };
  }, [c.id]);
  const last = saved?.runs.slice().sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).at(-1) ?? null;
  return (
    <PaperSheet>
      <ReadingBody>
        <h2>{c.name || c.id}</h2>
        <p class="ac-lead">{[tr('cloud.cls'), cloudWhen(c), c.enabled ? null : tr('routines.pausedWord')].filter(Boolean).join(' · ')}</p>
        <h3>{tr('automate.canvas.when')}</h3>
        <p>{c.next !== null && c.enabled ? tr('routines.nextAt', { when: cloudWhen(c), next: dayTime(l, c.next) }) : cloudWhen(c)}</p>
        <h3>{tr('automate.canvas.settings')}</h3>
        <VistaFacts rows={[
          [tr('routines.perms'), tr('cloud.permsText')],
          [tr('routines.ifFails'), tr('cloud.ifFailsText')],
          [tr('routines.where'), tr('cloud.where')],
        ]} />
        {c.ended && <p class="ac-lead">{tr('cloud.ended', { reason: c.ended })}</p>}
        <h3>{tr('automate.canvas.lastRun')}</h3>
        {last ? (
          <p class="ac-lead">{[last.at !== null ? dayTime(l, last.at, Date.now(), true) : null, cloudRunStatus(last.status), last.title].filter(Boolean).join(' · ')}</p>
        ) : <p class="ac-lead">{tr('automate.canvas.noRuns')}</p>}
      </ReadingBody>
    </PaperSheet>
  );
}

/** How a recipe is asked for from a session's box, its instructions and whether the assistant may use it alone. */
export function RecipeText({ r, onModelMayUse }: { r: RecipeView; onModelMayUse?: () => void }): VNode {
  const tr = t.value;
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let on = true;
    setText(null);
    // A recipe is a skill with a form: its instructions are the skill's body, without the front matter.
    void api.library.piece(r.layer, 'skill', r.name).then((x) => { if (on) setText(parseSkill(x.text).body.trim()); }, () => { if (on) setText(''); });
    return () => { on = false; };
  }, [r.layer, r.name]);
  return (
    <ReadingBody>
      <h3>{tr('automate.canvas.inSessions')}</h3>
      <p><code class="code-chip">{r.invocation}</code></p>
      {text ? (
        <>
          <h3>{tr('automate.canvas.instructions')}</h3>
          <MarkdownDoc text={text} />
        </>
      ) : null}
      {onModelMayUse && (
        <div class="md-row rc-switch ac-vista-switch">
          <span class="grow"><span id={`ac-mmu-${r.name}`}>{tr('recipes.modelMayUse')}</span><br /><span class="meta">{tr('recipes.modelMayUseHint')}</span></span>
          <Switch checked={r.modelMayUse} aria-labelledby={`ac-mmu-${r.name}`} onChange={() => onModelMayUse()} />
        </div>
      )}
    </ReadingBody>
  );
}

/** A recipe that cannot be launched from here: what it does, what it asks for and its instructions. */
export function RecipeVista({ r, notes, onModelMayUse }: { r: RecipeView; notes?: ComponentChildren; onModelMayUse?: () => void }): VNode {
  const tr = t.value;
  const fields = r.fields;
  return (
    <PaperSheet>
      <ReadingBody>
        <h2>{r.title}</h2>
        <p class="ac-lead">{[tr('library.recipe'), r.project ? projectName(r.project.path) : null, r.fields.length ? tr('recipes.asks', { list: r.fields.filter((f) => f.required).map((f) => f.title).join(' · ') || tr('recipes.oneClick') }) : tr('recipes.oneClick')].filter(Boolean).join(' · ')}</p>
        {notes ? <div class="ac-notes">{notes}</div> : null}
        {r.description && <>
          <h3>{tr('automate.canvas.description')}</h3>
          <p>{r.description}</p>
        </>}
        {(fields.length > 0 || r.needsFiles) && <>
          <h3>{tr('automate.canvas.fields')}</h3>
          {fields.length > 0 && (
            <ul>
              {fields.map((f) => (
                <li key={f.id}>
                  <strong>{f.title}</strong>
                  {f.required ? '' : ` (${tr('automate.canvas.optional')})`}
                  {f.description ? `: ${f.description}` : ''}
                  {f.options?.length ? ` · ${(f.optionLabels?.length ? f.optionLabels : f.options).join(' · ')}` : ''}
                </li>
              ))}
            </ul>
          )}
          {r.needsFiles && <p>{tr('recipes.editor.needsFiles')}</p>}
        </>}
      </ReadingBody>
      <RecipeText r={r} onModelMayUse={onModelMayUse} />
    </PaperSheet>
  );
}

/** A skill or an agent: its text, formatted as the reader shows a Markdown document. */
export function SkillVista({ piece, layer, text, folder, notes }: { piece: LibraryPieceView; layer: string; text: string | null; folder?: string; notes?: ComponentChildren }): VNode {
  const tr = t.value;
  const body = text ? parseSkill(text).body.trim() : '';
  return (
    <PaperSheet>
      <ReadingBody>
        <h2>{piece.title || piece.name}</h2>
        <p class="ac-lead">{[piece.kind === 'agent' ? tr('library.kind.agent') : piece.kind === 'command' ? tr('library.kind.command') : tr('library.kind.skill'), layer, piece.recipe ? tr('library.recipe') : null, piece.enabled ? null : tr('library.offHint')].filter(Boolean).join(' · ')}</p>
        {notes ? <div class="ac-notes">{notes}</div> : null}
        {piece.description && <>
          <h3>{tr('automate.canvas.description')}</h3>
          <p>{piece.description}</p>
        </>}
        <h3>{tr('automate.canvas.inSessions')}</h3>
        <p><code class="code-chip">{piece.invocation}</code></p>
        {folder && <><h3>{tr('library.folder')}</h3><p class="mono">{folder}</p></>}
        {body ? (
          <>
            <h3>{tr('automate.canvas.instructions')}</h3>
            <MarkdownDoc text={body} />
          </>
        ) : null}
      </ReadingBody>
    </PaperSheet>
  );
}

/** A recipe's or skill's draft as a document, in a session: what the form holds now, each proposal's. */
export function PieceDraftVista({ form }: { form: PieceFormView }): VNode {
  const tr = t.value;
  const fields = form.fields ?? [];
  return (
    <PaperSheet>
      <ReadingBody>
        <h2>{form.title || form.name}</h2>
        <p class="ac-lead">{[form.piece === 'recipe' ? tr('library.recipe') : tr('library.kind.skill'), tr('builder.automate.unsaved')].join(' · ')}</p>
        {form.description && <>
          <h3>{tr('automate.canvas.description')}</h3>
          <p>{form.description}</p>
        </>}
        {form.piece === 'recipe' && <>
          <h3>{tr('automate.canvas.fields')}</h3>
          {fields.length > 0 ? (
            <ul>
              {fields.map((f) => (
                <li key={f.id}>
                  <strong>{f.title}</strong>
                  {f.required === false ? ` (${tr('automate.canvas.optional')})` : ''}
                  {f.description ? `: ${f.description}` : ''}
                  {f.options?.length ? ` · ${f.options.map((o) => (typeof o === 'string' ? o : o.label)).join(' · ')}` : ''}
                </li>
              ))}
            </ul>
          ) : <p>{tr('recipes.editor.noFields')}</p>}
          {form.needsFiles && <p>{tr('recipes.editor.needsFiles')}</p>}
        </>}
        <h3>{tr('automate.canvas.inSessions')}</h3>
        <p><code class="code-chip">{`/battuta:${form.name}`}</code></p>
        {form.instructions && <>
          <h3>{tr('automate.canvas.instructions')}</h3>
          <MarkdownDoc text={form.instructions} />
        </>}
      </ReadingBody>
    </PaperSheet>
  );
}

/** A cloud run as a document inside the routine's canvas (4B): what Battuta read of it, never more. */
export function CloudRunVista({ routineId, runId }: { routineId: string; runId: string }): VNode {
  const tr = t.value;
  const l = lang();
  const { page, problem, loading, load, busy, routineName } = useCloudRunPage(routineId, runId);
  const run = page?.run;
  const link = run?.link && (run.link.startsWith('https://claude.ai/') || run.link.startsWith('https://github.com/')) ? run.link : null;
  return (
    <PaperSheet>
      <ReadingBody>
        <h2>{run?.title || tr('cloudRun.untitled')}</h2>
        <p class="ac-lead">{[routineName, tr('cloudRun.chip'), run ? cloudRunStatus(run.status) : null].filter(Boolean).join(' · ')}</p>
        {run && (
          <>
            <VistaFacts rows={[
              [tr('cloudRun.factStatus'), cloudRunStatus(run.status)],
              ...(run.at !== null ? [[tr('cloudRun.factWhen'), dayTime(l, run.at, Date.now(), true)] as const] : []),
              ...(run.durationMs !== null ? [[tr('cloudRun.factDuration'), elapsed(l, run.durationMs)] as const] : []),
              ...(run.branch ? [[tr('cloudRun.factBranch'), <code class="code-chip">{run.branch}</code>] as const] : []),
              ...(link ? [[tr('cloudRun.factLink'), <a href={link} target="_blank" rel="noopener noreferrer">{run.link}</a>] as const] : []),
            ]} />
            <h3>{tr('cloudRun.summaryFrom')}</h3>
            <p class="ac-order">{run.summary ?? tr('cloudRun.noSummary')}</p>
            <p class="ac-lead"><Button variant="link" type="button" disabled={busy} onClick={load}>{tr(loading ? 'cloudRun.loading' : 'cloudRun.readAgain')}</Button></p>
          </>
        )}
        {problem === 'not-cached' && (
          <>
            <h3>{tr('cloudRun.notCachedTitle')}</h3>
            <p>{tr('cloudRun.notCachedText')}</p>
            <p><Button variant="primary" type="button" disabled={busy} onClick={load}>{tr(loading ? 'cloudRun.loading' : 'cloudRun.load')}</Button></p>
          </>
        )}
        {problem === 'not-found' && <p>{tr('cloudRun.notFound')}</p>}
        {problem === 'failed' && <p class="error">{tr('cloudRun.readFailed')}</p>}
      </ReadingBody>
    </PaperSheet>
  );
}
