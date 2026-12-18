import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { Key } from '../../../src/shared/i18n/t.ts';
import type { AutomationElement, PageEditView, PieceFormView } from '../../../src/shared/api.ts';
import type { SessionOrigin } from '../session-origin.ts';
import { checkFields } from '../../../src/shared/recipes.ts';
import { api, ApiError } from '../api.ts';
import { askConfirm } from '../confirm.ts';
import { showToast } from '../toast.ts';
import { leaveGuard, openSession, t } from '../store.ts';
import { sessions } from '../sessions.ts';
import { isOn } from '../modules.ts';
import { loadLibrary } from '../library.ts';
import { loadRecipes } from '../recipes.ts';
import { Button, PaperSheet } from '../design/primitives.tsx';
import { SkillForm, draftsOf, fieldStateOf, type SkillFormState } from '../components/SkillForm.tsx';
import { errorsFor, fieldsOf } from '../builder/server-fields.ts';
import { refusal } from '../builder/refusal.ts';
import { savePieceChange } from '../builder/piece-save.ts';
import './automate-edit.css';

/**
 * Editing a piece by hand in its canvas (4B): the form it already has, over what only a person may
 * change. Recipes and skills: their whole form, over the piece as it was opened (its etag), so a save
 * never writes over one that changed meanwhile. With a draft open in a session, it says so and does
 * not edit over it. A routine's hand edit is its Ajustes tab now.
 */

/** What only the AI can change, and its door. */
export function EditingElsewhere({ sessionId, origin, what, expected, onGone }: {
  sessionId: string;
  origin: SessionOrigin;
  what: string;
  expected: AutomationElement;
  onGone: () => void;
}): VNode {
  const tr = t.value;
  const session = sessions.value.find((x) => x.id === sessionId);
  const open = () => openSession(sessionId, { from: origin });
  const discard = () => void askConfirm({
    title: tr('automate.edit.discard'),
    body: tr('automate.edit.discardConfirm', { name: what }),
    action: tr('automate.edit.discard'),
    danger: true,
    onYes: async () => {
      try {
        await api.automationDiscard(sessionId, expected);
        showToast(tr('automate.edit.discarded'));
        onGone();
      } catch (e) {
        // Another element's draft there now (the session moved on): said, never that one discarded.
        showToast(e instanceof ApiError && e.status === 409 ? tr('automate.edit.draftMoved') : tr('files.failed', { detail: e instanceof Error ? e.message : '' }));
        onGone();
      }
    },
  });
  return (
    <PaperSheet>
      <div class="ac-edit-elsewhere" role="note">
        <p>{tr('automate.edit.editingThere', { name: session?.name ?? sessionId.slice(0, 8) })}</p>
        <div class="actions">
          <Button variant="primary" size="sm" onClick={open}>{tr('automate.edit.open')}</Button>
          <Button size="sm" onClick={discard}>{tr('automate.edit.discard')}</Button>
        </div>
      </div>
    </PaperSheet>
  );
}

/** The fields of a recipe or skill that differ between the one the form opened with and the one now. */
function pieceChanges(before: PageEditView, after: PageEditView): string[] {
  const tr = t.value;
  const out: string[] = [];
  if ((before.recipe?.title ?? '') !== (after.recipe?.title ?? '')) out.push(tr('recipes.editor.title'));
  if (before.description !== after.description) out.push(tr('automate.canvas.description'));
  if (before.instructions !== after.instructions) out.push(tr('automate.canvas.instructions'));
  if (JSON.stringify(before.recipe?.fields ?? []) !== JSON.stringify(after.recipe?.fields ?? [])) out.push(tr('automate.canvas.fields'));
  if (!!before.recipe?.needsFiles !== !!after.recipe?.needsFiles) out.push(tr('recipes.editor.needsFiles'));
  if (!!before.recipe?.modelMayUse !== !!after.recipe?.modelMayUse) out.push(tr('recipes.modelMayUse'));
  return out;
}

/** The piece's form state from what the server has. */
function formOf(v: PageEditView): SkillFormState {
  return {
    kind: v.kind,
    name: v.name,
    title: v.recipe?.title ?? '',
    description: v.description,
    instructions: v.instructions,
    fields: (v.recipe?.fields ?? []).map(fieldStateOf),
    needsFiles: v.recipe?.needsFiles ?? false,
    modelMayUse: v.recipe?.modelMayUse ?? false,
  };
}

/**
 * A recipe's or skill's Editar tab: the form it already has, saved over the piece as it was opened.
 * A change made meanwhile (409) is shown, never written over; its values are one click away.
 */
export function PieceEdit({ name, kind, editing, origin, onGone }: {
  name: string;
  kind: 'recipe' | 'skill';
  editing?: { sessionId: string } | null;
  origin: SessionOrigin;
  onGone: () => void;
}): VNode {
  const tr = t.value;
  const [view, setView] = useState<PageEditView | null>(null);
  const [form, setForm] = useState<SkillFormState | null>(null);
  const [etag, setEtag] = useState('');
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<Key | null>(null);
  const [serverErrors, setServerErrors] = useState<Record<string, string>>({});
  const [changed, setChanged] = useState<PageEditView | null>(null);
  useEffect(() => {
    let on = true;
    setView(null); setForm(null); setError(null); setChanged(null); setDirty(false); setTried(false);
    void api.library.edit(name).then(
      (v) => { if (!on) return; setView(v); setEtag(v.etag); setForm(formOf(v)); },
      (e: unknown) => { if (on) setError(e instanceof ApiError && e.status === 404 ? 'recipes.editor.err.notFound' : 'automate.edit.saveFailed'); },
    );
    return () => { on = false; };
  }, [name]);
  useEffect(() => {
    if (!dirty) { leaveGuard.current = null; return; }
    const unload = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    leaveGuard.current = () => window.confirm(tr('recipes.editor.leave'));
    window.addEventListener('beforeunload', unload);
    return () => { window.removeEventListener('beforeunload', unload); leaveGuard.current = null; };
  }, [dirty]);
  if (editing) return <EditingElsewhere sessionId={editing.sessionId} origin={origin} what={view?.recipe?.title ?? name} expected={{ kind: 'piece', name }} onGone={onGone} />;
  if (!form || !view) return <PaperSheet><p class="ac-lead" role="status">{error ? tr(error) : tr('automate.edit.loading')}</p></PaperSheet>;
  if (view.problems?.length) return <PaperSheet><p class="ac-edit-lead" role="note">{tr('recipes.editor.err.formUnsupported')}</p></PaperSheet>;
  const recipesOn = isOn('recipes');
  const drafts = form.kind === 'recipe' ? draftsOf(form.fields) : [];
  const fieldProblem = form.kind === 'recipe' ? checkFields(drafts) : null;
  const problems: Key[] = [
    ...(!form.description.trim() ? ['recipes.editor.err.noDescription' as Key] : []),
    ...(!form.instructions.trim() ? ['recipes.editor.err.emptyInstructions' as Key] : []),
    ...(fieldProblem ? [refusal(fieldProblem)] : []),
  ];
  const set = (x: Partial<SkillFormState>) => { setForm((f) => (f ? { ...f, ...x } : f)); setDirty(true); setError(null); setServerErrors({}); };
  const save = async () => {
    setTried(true);
    if (problems.length) return;
    setBusy(true); setError(null); setServerErrors({}); setChanged(null);
    try {
      const body: PieceFormView = {
        piece: form.kind,
        name,
        description: form.description.trim(),
        instructions: form.instructions.trim(),
        ...(form.kind === 'recipe' ? {
          ...(form.title.trim() ? { title: form.title.trim() } : {}),
          fields: drafts,
          needsFiles: form.needsFiles,
          modelMayUse: form.modelMayUse,
        } : {}),
      };
      const out = await savePieceChange(name, body, etag);
      if ('changed' in out) {
        setChanged(out.changed);
        return;
      }
      setEtag(out.etag);
      setDirty(false);
      showToast(tr('recipes.editor.saved', { name }));
      void loadLibrary().catch(() => {});
      if (recipesOn) void loadRecipes().catch(() => {});
    } catch (e) {
      const fields = fieldsOf(e);
      if (fields.length) {
        const map: Record<string, string> = { name: 'name', title: 'title', instructions: 'instructions', description: 'description' };
        form.fields.forEach((_, i) => { map[`fields.${i}.title`] = `field-${i}`; });
        setServerErrors(errorsFor(fields, tr, map).byField);
        return;
      }
      setError(refusal(e instanceof Error ? e.message : '', { fallback: 'automate.edit.saveFailed', notFound: 'recipes.editor.err.notFound' }));
    } finally { setBusy(false); }
  };
  return (
    <PaperSheet>
      <form class="ac-edit" noValidate onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <p class="ac-edit-lead">{tr(kind === 'recipe' ? 'automate.edit.recipeLead' : 'automate.edit.skillLead')}</p>
        {/* The form's parts in a column, as on the new-recipe page: the kind's help under its selector. */}
        <div class="rn-steps">
          <SkillForm
            form={form}
            onChange={set}
            onKind={(k) => set({ kind: k })}
            name={name}
            nameFixed
            onName={() => {}}
            drafts={drafts}
            recipesOn={recipesOn}
            tried={tried}
            serverErrors={serverErrors}
          />
        </div>
        {error && <p class="error" role="alert">{tr(error)}</p>}
        {tried && problems.length > 0 && <ul class="ac-edit-problems" role="alert">{problems.map((k) => <li key={k}>{tr(k)}</li>)}</ul>}
        {changed && (
          <div class="ac-edit-changed" role="status">
            <p>{tr('automate.edit.changedFields', { fields: pieceChanges(view, changed).join(', ') || tr('automate.edit.changed') })}</p>
            <div class="actions">
              <Button size="sm" onClick={() => { setView(changed); setForm(formOf(changed)); setEtag(changed.etag); setChanged(null); setError(null); setDirty(false); }}>{tr('automate.edit.reload')}</Button>
            </div>
          </div>
        )}
        <div class="ac-edit-actions">
          <Button variant="primary" size="sm" type="submit" disabled={busy || (tried && problems.length > 0)}>{tr('automate.edit.save')}</Button>
        </div>
      </form>
    </PaperSheet>
  );
}
