import { useEffect, useRef, useState } from 'preact/hooks';
import { t, go, leaveGuard } from '../store.ts';
import { Button, DetailHeader, PageTabs } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { showToast } from '../toast.ts';
import { isOn } from '../modules.ts';
import { loadRecipes } from '../recipes.ts';
import { libraryView, loadLibrary } from '../library.ts';
import { RecipeFields } from '../components/RecipeForm.tsx';
import { SkillForm, draftsOf, nameOf, viewField, type SkillFormState } from '../components/SkillForm.tsx';
import { focusFirstInvalid } from '../builder/form-note.tsx';
import { errorsFor, fieldsOf } from '../builder/server-fields.ts';
import { refusal, refusalDetail } from '../builder/refusal.ts';
import { checkFields, schemaOf, launchLabels, launchText, SCHEMA_FILE } from '../../../src/shared/recipes.ts';

/** The skill's own file, as the Agent Skills standard names it. */
const SKILL_FILE = 'SKILL.md';
import { newSkillText, withMetadata, recipeMetadata, validSkillName, MAX_DESCRIPTION } from '../../../src/shared/skill-format.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';

/**
 * The editor's address in Recetas and Skills, #/recipes/_new: `_` is never in a skill's name, so it
 * cannot be taken for one. A piece of «Tuya» is changed with «Editar», in a session's «Automatizar».
 */
export const EDITOR_ID = '_new';

/**
 * «Crear una receta a mano» and «Crear una skill a mano» (spec 6): a new skill or recipe of «Tuya», by hand, with nothing
 * spent. Skill / Receta at the top; what it does; a recipe's fields, files and instructions; on the
 * right, the form as people will see it, what the session gets and the files that will be written,
 * composed as the server composes them.
 */
export function RecipeEditor({ startKind }: { startKind: 'skill' | 'recipe' }) {
  const tr = t.value;
  const recipesOn = isOn('recipes');
  const [f, setF] = useState<SkillFormState>({ kind: recipesOn ? startKind : 'skill', name: '', title: '', description: '', instructions: '', fields: [], needsFiles: false, modelMayUse: false });
  const [nameTouched, setNameTouched] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [tab, setTab] = useState<'form' | 'message' | 'files'>('form');
  const [sample, setSample] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [generalErrors, setGeneralErrors] = useState<string[]>([]);
  const [focusToken, setFocusToken] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => { if (focusToken) focusFirstInvalid(formRef.current); }, [focusToken]);
  const [tried, setTried] = useState(false);
  const set = (x: Partial<SkillFormState>) => { setDirty(true); setF((v) => ({ ...v, ...x })); };
  useEffect(() => { if (!libraryView.value) void loadLibrary().catch(() => {}); }, []);
  // Leaving with changes not saved asks first: closing the tab, and moving elsewhere in Battuta (the
  // store asks before the screen changes, so staying keeps what was typed).
  const saving = useRef(false);
  useEffect(() => {
    if (!dirty) return;
    const unload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    leaveGuard.current = () => saving.current || window.confirm(tr('recipes.editor.leave'));
    window.addEventListener('beforeunload', unload);
    return () => { window.removeEventListener('beforeunload', unload); leaveGuard.current = null; };
  }, [dirty]);

  const isRecipe = f.kind === 'recipe';
  // The name follows the title while creating, until the person writes one; it never changes once saved.
  const name = nameTouched ? f.name : nameOf(isRecipe ? f.title : f.name);
  const drafts = isRecipe ? draftsOf(f.fields, []) : [];
  const fieldProblem = isRecipe ? checkFields(drafts) : null;
  const titles = drafts.map((d) => d.title.normalize('NFC').toLowerCase());
  const duplicate = new Set(titles).size !== titles.length;
  const mineLayer = libraryView.value?.layers.find((l) => l.kind === 'library');
  const taken = !!mineLayer?.pieces.some((p) => p.kind === 'skill' && p.name === name);
  // Another layer's skill with this name: a project's or Claude Code's (yours wins); an included one
  // cannot be shadowed by a new one (the server says kit-name), so that is said as a problem.
  const others = libraryView.value?.layers.filter((l) => l.kind !== 'library' && l.pieces.some((p) => p.kind === 'skill' && p.name === name)) ?? [];
  const elsewhere = others.filter((l) => l.kind !== 'builtin');
  const kitTaken = others.some((l) => l.kind === 'builtin');
  const problems: Key[] = [
    ...(!validSkillName(name) ? ['recipes.editor.err.badName' as Key] : []),
    ...(taken ? ['recipes.editor.err.exists' as Key] : []),
    ...(kitTaken ? ['recipes.editor.err.kitName' as Key] : []),
    ...(!f.description.trim() ? ['recipes.editor.err.noDescription' as Key] : []),
    ...(f.description.trim().length > MAX_DESCRIPTION ? ['recipes.editor.err.longDescription' as Key] : []),
    ...(!f.instructions.trim() ? ['recipes.editor.err.emptyInstructions' as Key] : []),
    ...(fieldProblem ? [refusal(fieldProblem)] : []),
    ...(duplicate ? ['recipes.editor.err.duplicateTitle' as Key] : []),
  ];

  // What will be written, composed by the same code as the server (src/shared/skill-format.ts).
  const base = { name, description: f.description.trim().replace(/\s+/g, ' '), instructions: f.instructions.trim() };
  const cleanTitle = f.title.trim().replace(/\s+/g, ' ');
  let md = newSkillText(base);
  md = isRecipe ? withMetadata(md, recipeMetadata({ ...(cleanTitle ? { title: cleanTitle } : {}), needsFiles: f.needsFiles, modelMayUse: f.modelMayUse })) : md;
  const schema = isRecipe ? schemaOf(drafts) : null;
  const fieldsShown = drafts.map(viewField);
  const message = launchText({
    invocation: `/battuta:${name || '…'}`, fields: fieldsShown, values: sample,
    attachments: f.needsFiles ? [{ path: tr('recipes.editor.sampleFile'), folder: false }] : [], labels: launchLabels(tr),
  });

  const doSave = async () => {
    setBusy(true); setError(null); setServerErrors({}); setGeneralErrors([]);
    try {
      const r = await api.library.save({
        mode: 'new', kind: f.kind, ...base,
        ...(isRecipe ? { ...(cleanTitle ? { title: cleanTitle } : {}), fields: drafts, needsFiles: f.needsFiles, modelMayUse: f.modelMayUse } : {}),
      });
      saving.current = true;
      setDirty(false);
      showToast(tr('recipes.editor.saved', { name: r.name }));
      void loadLibrary().catch(() => {});
      if (recipesOn) void loadRecipes().catch(() => {});
      if (isRecipe && recipesOn) go('recipes', r.name); else go('library', r.name);
    } catch (e) {
      const fields = fieldsOf(e);
      if (fields.length) {
        const map: Record<string, string> = { name: 'name', title: 'title', instructions: 'instructions' };
        f.fields.forEach((_, i) => { map[`fields.${i}.title`] = `field-${i}`; });
        const got = errorsFor(fields, tr, map);
        setServerErrors(got.byField);
        setGeneralErrors(got.general);
        setFocusToken((n) => n + 1);
        return;
      }
      const code = e instanceof ApiError ? e.message : e instanceof Error ? e.message : '';
      // A module turned off: which one, from what the server says.
      const module = e instanceof ApiError ? (e.body as { module?: string } | null)?.module : undefined;
      const off = code === 'module_disabled' && (module === 'library' || module === 'recipes');
      setError(tr(off ? (module === 'library' ? 'recipes.editor.err.libraryOff' : 'recipes.editor.err.moduleOff') : refusal(code, { notFound: 'recipes.editor.err.notFound' }), { detail: refusalDetail(code) }));
    } finally { setBusy(false); }
  };
  const save = async () => {
    setTried(true);
    if (problems.length || busy) return;
    await doSave();
  };

  const heading = tr(isRecipe ? 'recipes.editor.newRecipe' : 'recipes.editor.newSkill');
  return (
    <div class="re-page">
      <DetailHeader
        title={heading}
        meta={<span><Button variant="link" type="button" onClick={() => go(recipesOn ? 'recipes' : 'library')}>{tr(recipesOn ? 'recipes.title' : 'library.title')}</Button>{'\u00a0· '}{tr('recipes.editor.lead')}</span>}
      />
      <div class="rn-layout">
        <form ref={formRef} class="rn-steps" noValidate aria-label={heading} onInput={() => { setServerErrors({}); setGeneralErrors([]); }} onChange={() => { setServerErrors({}); setGeneralErrors([]); }} onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <SkillForm form={f} onChange={set} name={name} nameFixed={false} drafts={drafts} recipesOn={recipesOn} tried={tried} serverErrors={serverErrors}
            sameNameElsewhere={elsewhere.length > 0} autoFocus
            onKind={(k) => { if (!nameTouched && name) { setNameTouched(true); set({ kind: k, name }); } else set({ kind: k }); }}
            onName={(n) => { setNameTouched(true); set({ name: n }); }} />

          {error && <p class="error" role="alert">{error}</p>}
          {generalErrors.length > 0 && <p class="error" role="status">{generalErrors.join(' · ')}</p>}
          {tried && problems.length > 0 && <div class="error" role="alert"><ul>{problems.map((k) => <li key={k}>{tr(k, { detail: '' })}</li>)}</ul></div>}
          <div class="actions rn-actions">
            <Button variant="primary" type="submit" disabled={busy}>{tr('recipes.editor.save')}</Button>
            <Button variant="ghost" type="button" onClick={() => go(recipesOn ? 'recipes' : 'library')}>{tr('recipes.editor.cancel')}</Button>
          </div>
        </form>

        <aside class="rn-side re-side" aria-label={tr('recipes.editor.preview')}>
          <div class="panel rt-detail2">
            <PageTabs
              label={tr('recipes.editor.preview')}
              value={isRecipe ? tab : 'files'}
              onChange={setTab}
              idPrefix="re-tab"
              panelPrefix="re-panel"
              options={(['form', 'message', 'files'] as const)
                .filter((x) => isRecipe || x === 'files')
                .map((x) => ({ value: x, label: tr(`recipes.editor.tab.${x}`) }))}
            />
            {isRecipe && tab === 'form' && (
              <div role="tabpanel" id="re-panel-form" aria-labelledby="re-tab-form">
                <p class="rt-head-name">{f.title.trim() || name || '—'}</p>
                <p class="meta">{f.description.trim()}</p>
                {fieldsShown.length ? <RecipeFields fields={fieldsShown} values={sample} onChange={setSample} idPrefix="re-prev" /> : <p class="meta">{tr('recipes.editor.noFields')}</p>}
                {f.needsFiles && <p class="meta">{tr('recipes.editor.needsFilesShown')}</p>}
              </div>
            )}
            {isRecipe && tab === 'message' && (
              <div role="tabpanel" id="re-panel-message" aria-labelledby="re-tab-message">
                <span class="meta">{tr('recipes.editor.messageHelp')}</span>
                <pre class="code re-pre">{message}</pre>
              </div>
            )}
            {(!isRecipe || tab === 'files') && (
              <div role="tabpanel" id="re-panel-files" aria-labelledby="re-tab-files">
                <span class="rc-label mono">{SKILL_FILE}</span>
                <pre class="code re-pre">{md}</pre>
                {schema && <><span class="rc-label mono">{SCHEMA_FILE}</span><pre class="code re-pre">{JSON.stringify(schema, null, 2)}</pre></>}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
