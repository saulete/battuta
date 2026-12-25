import { DemoProjectCard } from '../components/DemoProjectCard.tsx';
import { editInSession } from '../automation.ts';
import { ActionMenu, BannerBar, Button, ColumnSearch, DetailHeader, Dialog, GroupHeading, ListRow, MasterDetail, PaperSheet, Sheet, TypeLabel, type ActionMenuItem, type ColumnHeadProps } from '../design/primitives.tsx';
import { useEffect, useRef, useState } from 'preact/hooks';
import { t, go, openSession, routeId, routeQuery, repoCreated, appState } from '../store.ts';
import { api, type RecipeLaunch } from '../api.ts';
import { projects, sessions, upsert, projectPathOf } from '../sessions.ts';
import { recipesView, loadRecipes, recipeProject, recipePrefill, launchError, recipeSource, asksText } from '../recipes.ts';
import { libraryTick } from '../library.ts';
import { showToast } from '../toast.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { Select } from '../design/primitives.tsx';
import { Pill } from '../components/Pill.tsx';
import { slug } from '../worktree-name.ts';
import { firstReadyAssistant, type AssistantId } from '../../../src/shared/assistants.ts';
import { RunOptions, useRunOptions } from '../components/RunOptions.tsx';
import { SkillProposalCard } from '../components/SkillProposalCard.tsx';
import { SkillDiff } from '../components/SkillDiff.tsx';
import { BridgeBanner } from './Library.tsx';
import { EDITOR_ID } from './RecipeEditor.tsx';
import { NewPiece } from './automate-new.tsx';
import { AutomateHome, TabLead } from './automate-home/index.ts';
import { AutomatePage, groupInfoLabel, projectFilter, useAutomateHead } from './automate-head.tsx';
import { AutomateCanvas, canvasAddress, canvasTabOf, type CanvasTab } from './automate-canvas.tsx';
import { RecipeText, RecipeVista } from './automate-vista.tsx';
import { PieceEdit } from './automate-edit.tsx';
import { RecipeRuns } from './automate-recipe-runs.tsx';
import { RecipeFields, RecipeAttachments, RecipeIndications, missingFields, type Picked } from '../components/RecipeForm.tsx';
import { TechDetail } from '../components/TechDetail.tsx';
import { errorsFor, fieldsOf } from '../builder/server-fields.ts';
import { focusFirstInvalid } from '../builder/form-note.tsx';
import { defaults, defaultFor } from '../models.ts';
import { isOn } from '../modules.ts';
import type { ProjectView, RecipeView } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { toastWorktreeRefusal } from '../worktree-refusal.ts';

const same = (a: { layer: string; name: string } | null, r: RecipeView) => !!a && a.layer === r.layer && a.name === r.name;

/**
 * «✦ Nueva receta»: Nueva sesión with the recipe's notice, in the project chosen here if there is one;
 * the session opens on «Automatizar» with a recipe's draft. Nothing is spent until its first message.
 */
export function newRecipe(projectId?: string): void {
  go('recipes', EDITOR_ID, undefined, projectId ? { project: projectId } : undefined);
}

/** `key` follows the group (a project by its path), `id` names its heading in the page. */
interface RecipeGroup { key: string; id: string; label: string; info: string; items: RecipeView[] }

/**
 * The recipes in the groups Recetas and Skills share, in this order, each only with something: Tuyas,
 * Tuyas en Claude Code, one per project (in the order they come), Incluidas en Battuta.
 */
function recipeGroups(list: RecipeView[]): RecipeGroup[] {
  const tr = t.value;
  const places = new Map<string, string>();
  for (const r of list) if (r.layerKind === 'project' && r.project && !places.has(r.project.path)) places.set(r.project.path, r.project.name);
  const groups: RecipeGroup[] = [
    { key: 'mine', id: 'rc-group-mine', label: tr('automate.group.mine'), info: tr('library.layer.userHint'), items: list.filter((r) => r.layerKind === 'library') },
    { key: 'claude', id: 'rc-group-claude', label: tr('automate.group.claudeUser'), info: tr('recipes.group.claudeUserHint'), items: list.filter((r) => r.layerKind === 'claude-user') },
    ...[...places].map(([path, name], i) => ({
      key: `project:${path}`,
      id: `rc-group-project-${i}`,
      label: tr('automate.group.project', { name }),
      info: tr('recipes.group.projectHint'),
      items: list.filter((r) => r.layerKind === 'project' && r.project?.path === path),
    })),
    { key: 'builtin', id: 'rc-group-builtin', label: tr('automate.group.builtin'), info: tr('recipes.kit.lead'), items: list.filter((r) => r.layerKind === 'builtin') },
  ];
  return groups.filter((g) => g.items.length > 0);
}
const matches = (r: RecipeView, q: string) => { const s = q.trim().toLowerCase(); return !s || r.title.toLowerCase().includes(s) || r.name.includes(s) || r.description.toLowerCase().includes(s); };

/** The projects a recipe may open its session in, the one worked in last first. */
const launchable = () => [...projects.value.filter((p) => p.exists && !p.hidden)].sort((a, b) => b.lastActivity - a.lastActivity);

/** Starts a recipe's session (one click or the form): uploads first, as the chat does, then the launch. */
async function launchRecipe(r: RecipeView, project: ProjectView, x: Omit<RecipeLaunch, 'layer' | 'name' | 'projectPath' | 'attachments'> & { files?: File[]; picked?: Picked[] }): Promise<void> {
  const tr = t.value;
  const uploaded: string[] = [];
  for (const f of x.files ?? []) uploaded.push((await api.attachNew(f)).path);
  const { files: _f, picked, ...rest } = x;
  const attachments = uploaded.length || picked?.length ? { attachments: { ...(uploaded.length ? { uploaded } : {}), ...(picked?.length ? { project: picked.map((p) => p.path) } : {}) } } : {};
  const { sessionId } = await api.recipes.launch({ layer: r.layer, name: r.name, projectPath: project.path, ...rest, ...attachments });
  showToast(tr('recipes.launched', { name: r.title }));
  upsert((await api.session(sessionId)).summary);
  openSession(sessionId, { from: { kind: 'recipes', name: r.name } });
}

/** «Hacer mi copia» / «Convertir en mía»: the recipe into «Tuya», where it can be changed. */
async function copyRecipe(r: RecipeView): Promise<void> {
  const tr = t.value;
  try { await api.recipes.copyToOwn(r.layer, r.name); showToast(tr('recipes.copied', { name: r.title })); await loadRecipes(); } catch (e) {
    showToast(e instanceof Error && e.message === 'exists' ? tr('recipes.copyExists', { name: r.title }) : tr('files.failed', { detail: e instanceof Error ? e.message : '' }));
  }
}

/** OpenCode is on in this Battuta: only then is there an assistant to choose. */
const opencodeOn = () => !!appState.value?.opencode?.on;
/** Both on: only then is there an assistant to choose. */
const bothOn = () => (appState.value?.ready ? appState.value.ready.includes('opencode') && appState.value.ready.includes('claude-code') : opencodeOn() && appState.value?.claudeCode?.on !== false);

/** The session's options (spec 6): the assistant, model, permissions and effort, and where it works. */
function useOptions() {
  const d = defaults.value;
  // The first assistant ready: Claude Code when it is, as before; OpenCode when only it is.
  const first: AssistantId = firstReadyAssistant(appState.value?.ready);
  // The same rule as a trial's (`useRunOptions`), followed while nobody picks one: the state that
  // arrives after the screen opened, or changes.
  const run = useRunOptions({ assistant: first, ...defaultFor(first), mode: d.permissionMode }, { both: bothOn() });
  const [where, setWhere] = useState<'main' | 'new'>('main');
  return { run, assistant: run.assistant, claude: run.assistant === 'claude-code', mode: run.mode, model: run.model, effortOk: run.effort, ultracode: run.ultracode, where, setWhere, choice: run.choice };
}

/** A recipe in the list: it only chooses. Its name, what it does or asks for, and its marks at the right. */
function Row({ r, on, onPick }: { r: RecipeView; on: boolean; onPick: () => void }) {
  const tr = t.value;
  const marks = [
    ...(r.layerKind !== 'library' && r.layerKind !== 'builtin' ? [<TypeLabel key="source">{recipeSource(r)}</TypeLabel>] : []),
    ...(r.hint ? [<TypeLabel key="hint" tone="accent">{tr('recipes.hintChip')}</TypeLabel>] : []),
    ...(!r.enabled ? [<TypeLabel key="off">{tr('library.off')}</TypeLabel>] : []),
    ...(r.replaced === 'copy' ? [<TypeLabel key="copy" tone="accent">{tr('recipes.kit.usingCopy')}</TypeLabel>] : []),
    ...(r.replaced === 'taken' ? [<TypeLabel key="taken" tone="amber">{tr('recipes.kit.takenChip')}</TypeLabel>] : []),
  ];
  return (
    <ListRow
      class={`rc-item${r.canLaunch ? '' : ' is-off'}`}
      selected={on}
      onClick={onPick}
      title={r.title}
      // What it does and, when it asks for data, what for: one line, cut at its end.
      subtitle={[r.description, r.needsFiles || r.fields.some((f) => f.required) ? asksText(r) : ''].filter(Boolean).join(' · ') || asksText(r)}
      trailing={marks.length ? <span class="rc-item-side">{marks}</span> : undefined}
    />
  );
}

/**
 * One recipe: it opens on its form (its own fields, Adjuntos, Indicaciones para esta vez, the
 * session's options and the project, and «Lanzar» at the end), with its instructions folded under it.
 */
function Detail({ r, project, onProject, onMine }: { r: RecipeView; project: ProjectView | null; onProject: (path: string) => void; onMine: () => void }) {
  const tr = t.value;
  const id = `rc-${r.name}`;
  const [values, setValues] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<File[]>([]);
  const [picked, setPicked] = useState<Picked[]>([]);
  const [indications, setIndications] = useState('');
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [generalErrors, setGeneralErrors] = useState<string[]>([]);
  // A recipe's data has its own namespace (`values.<id>`); the fields take it without the prefix.
  const recipeFieldErrors = Object.fromEntries(Object.entries(serverErrors).filter(([k]) => k.startsWith('values.')).map(([k, v]) => [k.slice('values.'.length), v]));
  const [focusToken, setFocusToken] = useState(0);
  const formRef = useRef<HTMLDivElement>(null);
  useEffect(() => { if (focusToken) focusFirstInvalid(formRef.current); }, [focusToken]);
  const [menu, setMenu] = useState<'assistant' | 'model' | 'mode' | 'where' | null>(null);
  const toggle = (m: NonNullable<typeof menu>) => (open: boolean) => setMenu(open ? m : null);
  const o = useOptions();
  useEffect(() => {
    // «Prueba esto» leaves this recipe's values and files; any other opens empty. Both
    // places of the form take them; the screen lets go of them when it leaves the recipe.
    const pre = recipePrefill.peek();
    const mine = pre?.name === r.name ? pre : null;
    setValues(mine?.values ?? {}); setFiles([]); setPicked(mine?.picked ?? []); setIndications(mine?.indications ?? ''); setTried(false);
    setServerErrors({}); setGeneralErrors([]);
    setReading(false);
  }, [r.layer, r.name]);
  // A project's skill launches only in its project.
  const fixed = r.project ? projects.value.find((p) => p.path === r.project!.path) ?? null : null;
  const where = fixed ?? project;
  // «Dónde» only with git and Worktrees on (spec 6).
  const [git, setGit] = useState(false);
  useEffect(() => { setGit(false); if (where && isOn('worktrees')) void api.placement(where.id).then((x) => setGit(x.git !== false), () => setGit(false)); }, [where?.id, repoCreated.value]);
  const [tail] = useState(() => Math.random().toString(36).slice(2, 6));
  const missing = missingFields(r.fields, values);
  const noFiles = r.needsFiles && !files.length && !picked.length;
  const list = launchable();
  // The chosen assistant is not ready (the server says which are; without its list nothing is held).
  const unready = !!appState.value?.ready && !o.run.ready;
  const launch = async () => {
    setTried(true);
    if (!where || missing.length || noFiles || busy || unready) return;
    setBusy(true); setServerErrors({}); setGeneralErrors([]);
    try {
      await launchRecipe(r, where, {
        values, files, picked, ...(indications.trim() ? { indications: indications.trim() } : {}),
        permissionMode: o.mode, ...(o.claude && !opencodeOn() ? {} : { assistant: o.assistant }), ...(o.model ? { model: o.model } : {}), ...(o.effortOk ? { effort: o.effortOk } : {}),
        // Ultracode is Claude Code's; a new worktree any assistant's (Battuta makes it before it starts).
        ...(o.claude && o.ultracode && o.choice?.ultracode ? { ultracode: true } : {}),
        ...(git && o.where === 'new' ? { worktree: slug(r.title, tail) } : {}),
      });
      setFiles([]); setPicked([]);
    } catch (e) {
      const fields = fieldsOf(e);
      if (fields.length) {
        const map = Object.fromEntries(r.fields.map((f) => [`values.${f.id}`, `values.${f.id}`]));
        const got = errorsFor(fields, tr, map);
        setServerErrors(got.byField);
        setGeneralErrors(got.general);
        setFocusToken((n) => n + 1);
      } else if (!toastWorktreeRefusal(e, where.id)) showToast(launchError(e, r.project?.name));
    } finally { setBusy(false); }
  };
  const toggleModel = async () => {
    try { await api.recipes.setModelMayUse(r.name, !r.modelMayUse); await loadRecipes(); } catch (e) { showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' })); }
  };
  const missingTitles = [...r.fields.filter((f) => missing.includes(f.id)).map((f) => f.title), ...(noFiles ? [tr('recipes.attachments')] : [])];
  // «Editar»: «Tuya»'s only, in a session's «Automatizar» tab (the one that made it, or a new one
  // here); off while it opens, so a double click opens one session.
  const [opening, setOpening] = useState(false);
  const edit = async () => {
    if (opening) return;
    setOpening(true);
    try { await editInSession({ kind: 'recipe', name: r.name, ...(where ? { projectPath: where.path } : {}) }); } finally { setOpening(false); }
  };
  // «La incluida ha cambiado»: the diff is read when asked, never on each draw.
  const [change, setChange] = useState<{ before: string; after: string } | null>(null);
  const [keeping, setKeeping] = useState(false);
  const included = recipesView.value?.recipes.find((x) => x.layerKind === 'builtin' && x.name === r.name);
  // The form is its own file: the instructions may be the same while it changed (or a script did).
  const formChanged = !!included && (JSON.stringify(included.fields) !== JSON.stringify(r.fields) || included.needsFiles !== r.needsFiles);
  const seeChange = async () => {
    if (!included) return;
    try {
      const [before, after] = await Promise.all([
        api.library.piece(included.layer, 'skill', r.name),
        api.library.piece(r.layer, 'skill', r.name),
      ]);
      setChange({ before: before.text, after: after.text });
    } catch (e) { showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' })); }
  };
  const keepMine = async () => {
    if (keeping) return;
    setKeeping(true);
    try { await api.recipes.keepMine(r.name); showToast(tr('recipes.kit.kept')); await loadRecipes(); }
    catch (e) { showToast(tr('files.failed', { detail: e instanceof Error ? e.message : '' })); }
    finally { setKeeping(false); }
  };
  const more: ActionMenuItem[] = [
    // What it delivered, in Entregables, by its name and layer; not offered with Entregables off.
    ...(isOn('deliverables') ? [{ label: tr('routines.seeDelivered'), icon: 'deliverables' as const, onClick: () => go('deliverables', undefined, undefined, { recipe: r.name, recipeLayer: r.layer }) }] : []),
    ...(r.layerKind === 'builtin' ? [{ label: tr('recipes.kit.copy'), icon: 'copy' as const, disabled: !!r.replaced, ...(r.replaced ? { tip: tr(r.replaced === 'copy' ? 'recipes.kit.usingCopy' : 'recipes.kit.taken') } : {}), server: true, onClick: () => void copyRecipe(r) }] : []),
    ...(r.replaced === 'copy' ? [{ label: tr('recipes.kit.seeMine'), icon: 'recipes' as const, onClick: onMine }] : []),
    ...(r.layerKind === 'builtin' ? [{ label: tr('recipes.kit.seeIncluded'), icon: 'book' as const, onClick: () => go('library', r.name, undefined, { layer: r.layer }) }] : []),
    ...(r.layerKind !== 'library' && r.layerKind !== 'builtin' ? [{ label: tr('recipes.copyMine'), icon: 'copy' as const, server: true, onClick: () => void copyRecipe(r) }] : []),
    ...(r.layerKind === 'library' ? [{ label: tr('recipes.seeLibrary'), icon: 'book' as const, onClick: () => go('library', r.name) }] : []),
  ];
  const runs = sessions.value.filter((s) => s.recipe?.name === r.name && s.recipe.layer === r.layer).length;
  const tabs: CanvasTab[] = ['vista', 'runs', ...(r.writable && r.layerKind === 'library' && !r.hint ? ['edit' as const] : [])];
  const tab = canvasTabOf(tabs);
  /** The instructions and the command, folded under the form. */
  const [reading, setReading] = useState(false);
  const mayUse = r.writable && !r.hint ? () => void toggleModel() : undefined;
  const notes = (
    <>
      {r.hint && <span class="meta proposal-note">{tr('recipes.hintNote')}</span>}
      {r.replaced === 'copy' && <span class="meta proposal-note">{tr('recipes.kit.usingCopy')}</span>}
      {r.replaced === 'taken' && <span class="proposal-note warn" role="note"><DesignIcon name="alert" size={14} />{tr('recipes.kit.taken')}</span>}
      {r.kitChanged && (
        <span class="proposal-note warn ac-kit-changed" role="note">
          <DesignIcon name="alert" size={14} />
          {tr('recipes.kit.changed')}
          <Button variant="link" type="button" onClick={() => void seeChange()}>{tr('recipes.kit.seeChange')}</Button>
          <Button variant="ghost" size="sm" type="button" disabled={keeping} onClick={() => void keepMine()}>{tr(keeping ? 'recipes.kit.keeping' : 'recipes.kit.keepMine')}</Button>
        </span>
      )}
      {!r.enabled && <span class="meta proposal-note">{tr('recipes.off')}</span>}
      {r.problems.map((x) => (
        <span key={x} class="proposal-note warn" role="note"><DesignIcon name="alert" size={14} />{tr(x.startsWith('schema-') || x === 'no-skill-md' ? `recipes.problem.${x}` as Key : `library.problem.${x}` as Key)}</span>
      ))}
      {r.problems.includes('schema-unreadable') && <TechDetail text={tr('recipes.problemDetail.schema-unreadable')} />}
    </>
  );
  return (
    <>
    <AutomateCanvas
      item={{
        kind: 'recipe',
        title: r.title,
        meta: <>
          <TypeLabel>{recipeSource(r)}</TypeLabel>
          {r.hint && <TypeLabel tone="accent">{tr('recipes.hintChip')}</TypeLabel>}
          {!r.writable && <TypeLabel>{tr('automate.canvas.readOnly')}</TypeLabel>}
        </>,
        readOnly: !r.writable,
        tabs,
        ...(runs ? { runs } : {}),
      }}
      tab={tab}
      onTab={(x) => canvasAddress({ tab: x }, { replace: true })}
      actions={<>
        {/* On its form, the button at its end launches it; from the other tabs, this one brings the form. */}
        {r.canLaunch && tab !== 'vista' && (
          <Button variant="primary" size="sm" icon="play" class="rc-to-form" onClick={() => canvasAddress({ tab: 'vista' }, { replace: true })}>
            {where ? tr('recipes.launchIn', { project: where.name }) : tr('recipes.launch')}
          </Button>
        )}
        {r.writable && r.layerKind === 'library' && !r.hint && (
          <Button size="sm" ai icon="pencil" disabled={opening} onClick={() => void edit()}>{tr('automate.canvas.editWithAi')}</Button>
        )}
        {more.length > 0 && <ActionMenu label={tr('automate.moreActions')} items={more} />}
      </>}
    >
      {tab === 'edit' ? (
        <PieceEdit
          name={r.name}
          kind="recipe"
          editing={r.editing}
          origin={{ kind: 'recipes', name: r.name }}
          onGone={() => { void loadRecipes().catch(() => {}); }}
        />
      ) : tab === 'runs' ? <RecipeRuns r={r} /> : r.canLaunch ? (
        <PaperSheet><div class="rc-detail" ref={formRef} onInput={() => { setServerErrors({}); setGeneralErrors([]); }} onChange={() => { setServerErrors({}); setGeneralErrors([]); }}>
          {r.description && <p class="ac-form-lead">{r.description}</p>}
          {notes}
          <div class="rc-form">
            {r.fields.length > 0 && <h3 class="h3">{tr('recipes.fields')}</h3>}
            <RecipeFields fields={r.fields} values={values} onChange={setValues} missing={tried ? missing : []} errors={recipeFieldErrors} idPrefix={id} />
            <RecipeAttachments projectId={where?.id ?? null} projectName={where?.name ?? ''} files={files} onFiles={setFiles} picked={picked} onPicked={setPicked} upload required={r.needsFiles} bad={tried && noFiles} />
            <RecipeIndications id={`${id}-ind`} value={indications} onChange={setIndications} />
            <div class="rc-options">
              <span class="rc-label">{tr('recipes.options')}</span>
              <RunOptions run={o.run} labelId={`${id}-assistant`} noteId={`${id}-unready`} menu={menu} onMenu={setMenu}>
                {git && (
                  <Pill label={tr(o.where === 'new' ? 'recipes.whereNew' : 'recipes.whereMain')} icon="git-branch" open={menu === 'where'} onToggle={toggle('where')}>
                    {(['main', 'new'] as const).map((w) => (
                      <button key={w} type="button" role="menuitemradio" aria-checked={o.where === w} class="menu-item" onClick={() => { o.setWhere(w); setMenu(null); }}>
                        <span class="grow">{tr(w === 'new' ? 'recipes.whereNew' : 'recipes.whereMain')}</span>{o.where === w && <DesignIcon name="check" size={13} />}
                      </button>
                    ))}
                  </Pill>
                )}
              </RunOptions>
            </div>
            {/* Where its session opens: a project's skill only in its own. */}
            <div class="rc-where">
              <span class="rc-label">{tr('recipes.project')}</span>
              {fixed || !list.length ? (where ? <span class="pill fixed static"><DesignIcon name="folder" size={13} />{where.name}</span> : <span class="meta">{tr('recipes.noProject')}</span>) : (
                <Select class="lb-project" aria-label={tr('recipes.project')} value={where?.path ?? ''} onChange={(e) => onProject((e.target as HTMLSelectElement).value)}>
                  {list.map((p) => <option key={p.path} value={p.path}>{p.name}</option>)}
                </Select>
              )}
            </div>
            {tried && missingTitles.length > 0 && <span class="error" role="alert">{tr('recipes.missing', { list: missingTitles.join(', ') })}</span>}
            {generalErrors.length > 0 && <span class="error" role="status">{generalErrors.join(' · ')}</span>}
            {/* The end of the form is the way out: nothing else launches it. */}
            <Button
              variant="primary"
              icon="play"
              class="rc-launch"
              disabled={!where || busy || unready}
              ariaDescribedby={unready ? `${id}-unready` : undefined}
              onClick={() => void launch()}
            >
              {where ? tr('recipes.launchIn', { project: where.name }) : tr('recipes.launch')}
            </Button>
          </div>
          <Sheet class="rc-instructions" elevated={false} title={tr('automate.canvas.instructions')} fold={{ open: reading, onToggle: () => setReading(!reading) }}>
            {reading ? <RecipeText r={r} onModelMayUse={mayUse} /> : null}
          </Sheet>
        </div></PaperSheet>
      ) : <RecipeVista r={r} notes={notes} onModelMayUse={mayUse} />}
    </AutomateCanvas>
    {change && (
      <Dialog
        title={tr('recipes.kit.diffTitle', { name: r.title })}
        size="wide"
        onClose={() => setChange(null)}
        actions={<Button variant="primary" onClick={() => setChange(null)}>{tr('common.close')}</Button>}
      >
        <p class="ds-meta">{tr('recipes.kit.diffLead')}</p>
        <SkillDiff before={change.before} after={change.after} label={tr('recipes.kit.diffLabel')} sameLabel={tr(formChanged ? 'recipes.kit.formChanged' : 'recipes.kit.otherFiles')} />
      </Dialog>
    )}
    </>
  );
}

/**
 * Recetas: the jobs explained once that anyone launches, in one click or with a short
 * form. Born by asking a session («✦ Nueva receta» opens one) or by hand («Crear una receta a mano»),
 * kept in the Library as standard skills.
 */
/** Recetas, or the new canvas at its address (two screens: neither keeps the other's state). */
export function Recipes() {
  return routeId.value === EDITOR_ID ? <NewPiece kind="recipe" /> : <RecipesList />;
}

function RecipesList() {
  const tr = t.value;
  const v = recipesView.value;
  const automate = useAutomateHead();
  const [failed, setFailed] = useState(false);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState<{ layer: string; name: string } | null>(null);
  // A phone shows one pane: the list, or the chosen recipe's detail.
  const [pane, setPane] = useState<'list' | 'detail'>('list');
  const list = launchable();
  // A project's own recipes in the address: the panel's «Ver todas» opens the screen on
  // them; a reload, «atrás» or a link keep it. Resolved at render, so it holds also when the list of
  // projects arrives a moment after the page.
  const scope = projectPathOf(routeQuery.value.get('project'));
  const scopeName = scope ? projects.value.find((p) => p.path === scope)?.name ?? scope.split(/[\\/]/).pop() ?? '' : '';
  const scoped = (all: RecipeView[]) => (scope ? all.filter((r) => r.project?.path === scope) : all);
  // Where a recipe's session opens, which is another thing than the project the address scopes to:
  // `recipeProject` is only that destination, left by Nueva sesión's box or the header's selector.
  const [launchPath, setLaunchPath] = useState<string | null>(recipeProject.peek());
  const project = list.find((p) => p.path === launchPath) ?? list[0] ?? null;
  const read = () => void loadRecipes().then(() => setFailed(false), () => setFailed(true));
  useEffect(read, []);
  useEffect(() => { if (libraryTick.value) read(); }, [libraryTick.value]);
  // #/recipes/<name>: that recipe of «Tuya» (or the first of that name), from Nueva sesión or a card.
  // With a project, only the recipes it has: one of another is never opened in its place.
  useEffect(() => {
    const n = routeId.value;
    if (!n || !v) return;
    const pool = scoped(v.recipes);
    // The one chosen by hand, if it has that name and is still listed, stays (the same name lives in «Tuya» and in a project).
    if (sel && sel.name === n && pool.some((x) => same(sel, x))) return;
    const r = scope
      ? pool.find((x) => x.name === n && x.layerKind === 'library') ?? pool.find((x) => x.name === n)
      : v.recipes.find((x) => x.name === n && x.layerKind === 'library') ?? v.recipes.find((x) => x.name === n);
    if (r) { setSel({ layer: r.layer, name: r.name }); setPane('detail'); }
  }, [routeId.value, !!v, scope]);
  useEffect(() => { if (recipeProject.value) { setLaunchPath(recipeProject.value); recipeProject.value = null; } }, [recipeProject.value]);
  // «Prueba esto»'s values are for the recipe it opened: gone with another recipe or another screen.
  useEffect(() => { const pre = recipePrefill.peek(); if (pre && sel && sel.name !== pre.name) recipePrefill.value = null; }, [sel?.name]);
  useEffect(() => () => { recipePrefill.value = null; }, []);
  // Filtros › Proyecto: the projects with recipes of their own. The recipe chosen (or the one the
  // address names) stays in the address while the new choice still lists it.
  const wanted = routeQuery.value.get('project');
  const pickProject = (id: string) => {
    const to = projectPathOf(id || null);
    const name = sel?.name ?? routeId.value;
    const keep = name && v?.recipes.some((r) => r.name === name && (!to || r.project?.path === to)) ? name : undefined;
    go('recipes', keep, undefined, { project: id });
  };
  const { filter, chip } = projectFilter({
    paths: (v?.recipes ?? []).flatMap((r) => (r.layerKind === 'project' && r.project ? [r.project.path] : [])),
    wanted,
    wantedName: scopeName || wanted || '',
    name: 'rc-project',
    onPick: pickProject,
  });
  // The same head in every state: Filtros and «···» beside the title, the search and «✦ Nueva receta» under the tabs.
  const head: ColumnHeadProps = {
    ...automate,
    actions: (
      <>
        {filter}
        <ActionMenu
          label={tr('automate.moreActions')}
          // Written by hand, with nothing spent (spec 6).
          items={[{ label: tr('recipes.createByHand'), icon: 'pencil', onClick: () => go('recipes', EDITOR_ID, undefined, { tab: 'edit', project: wanted }) }]}
        />
      </>
    ),
    chips: chip ?? undefined,
    tools: (
      <>
        <ColumnSearch value={q} placeholder={tr('recipes.search')} onInput={setQ} />
        <Button variant="primary" size="sm" ai onClick={() => newRecipe(wanted ?? undefined)}>{tr('recipes.new')}</Button>
      </>
    ),
  };
  if (!v) {
    return (
      <AutomatePage head={head} class="rc-screen" busy={!failed}>
        {failed && <BannerBar tone="amber" action={<Button size="sm" onClick={read}>{tr('recipes.retry')}</Button>}>{tr('recipes.loadFailed')}</BannerBar>}
      </AutomatePage>
    );
  }
  // One project: its own recipes alone. Its chip (or Filtros) takes the project out of the address.
  const mine = scoped(v.recipes);
  const shown = mine.filter((r) => matches(r, q));
  const chosen = mine.find((r) => same(sel, r)) ?? null;
  // The address names a recipe this project does not have: said, never another in its place.
  const asked = routeId.value;
  const outside = scope && asked && !mine.some((r) => r.name === asked) ? asked : null;
  const pick = (r: RecipeView) => { setSel({ layer: r.layer, name: r.name }); setPane('detail'); };
  // Back to the list: an address that named a recipe lets go of it, so a reload does not open it again.
  const back = () => { setPane('list'); if (routeId.value) go('recipes', undefined, undefined, { project: routeQuery.value.get('project') }); };
  const row = (r: RecipeView) => <Row key={`${r.layer}:${r.name}`} r={r} on={same(sel, r)} onPick={() => pick(r)} />;
  return (
    <MasterDetail
      class="rc-screen"
      listLabel={tr('recipes.title')}
      pane={outside ? 'detail' : pane}
      onBack={back}
      backLabel={tr('automate.backTo', { name: tr('recipes.title') })}
      head={{
        ...head,
        notices: (
          <>
            {/* With a project in the address, that one is where its recipes launch: nothing to choose. */}
            {scope && (
              <span class="rc-project">
                <span class="meta">{tr('recipes.project')}</span>
                <span class="pill fixed static" title={tr('recipes.projectHint')}><DesignIcon name="folder" size={13} />{scopeName}</span>
              </span>
            )}
            <BridgeBanner v={{ ...v, layers: [] }} />
          </>
        ),
      }}
      list={(
        <>
          {!q.trim() && <TabLead tab="recipes" />}
          {v.proposals.length > 0 && (
            <section class="rc-group" aria-labelledby="rc-group-proposals">
              <GroupHeading id="rc-group-proposals" label={tr('automate.group.proposals')} count={v.proposals.length} />
              {v.proposals.map((p) => <div key={p.id} class="lb-proposal"><SkillProposalCard item={{ kind: 'skill-proposal', id: p.id, skill: p.draft, status: 'waiting' }} /></div>)}
            </section>
          )}
          {!v.recipes.length && <p class="meta rc-note">{tr('recipes.empty')}</p>}
          {scope && !mine.length && <p class="meta rc-note">{tr('recipes.noneInProject', { name: scopeName })}</p>}
          {recipeGroups(shown).map((g) => (
            <section key={g.key} class="rc-group" aria-labelledby={g.id}>
              <GroupHeading id={g.id} label={g.label} count={g.items.length} info={g.info} infoLabel={groupInfoLabel(g.label)} />
              {g.items.map(row)}
            </section>
          ))}
          {mine.length > 0 && !shown.length && <p class="meta rc-note">{tr('recipes.noMatch', { q })}</p>}
          <div class="rc-foot">
            <div class="rc-how">
              <span class="rc-how-title"><DesignIcon name="chat" size={15} />{tr('recipes.howTitle')}</span>
              <span class="meta">{tr('recipes.how')}</span>
            </div>
            {/* The demo project: somewhere to try the recipes without touching anything. */}
            {!scope && <DemoProjectCard place="recipes" />}
          </div>
        </>
      )}
      detail={outside ? (
        // The address names a recipe this project does not have: said; the project's chip is the way back to every one.
        <div class="rt-detail2"><span class="meta">{tr('recipes.notInProject', { name: outside, project: scopeName })}</span></div>
      ) : chosen ? <Detail r={chosen} project={project} onProject={setLaunchPath} onMine={() => { setQ(''); setSel({ layer: 'user-local', name: chosen.name }); }} /> : <AutomateHome tab="recipes" />}
      bareDetail={!outside}
    />
  );
}
