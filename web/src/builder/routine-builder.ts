import type { T } from '../../../src/shared/i18n/t.ts';
import type { RecipeView } from '../../../src/shared/api.ts';
import type { RoutineDraft } from '../../../src/shared/chat.ts';
import type { RoutineDraftState } from '../routine-draft.ts';
import { recipeKeyOf, type RoutineFormField } from './form-model.ts';
import { errorsFor, fieldsOf } from './server-fields.ts';
import { appliedMarks, declinedMarks } from './draft-rules.ts';

/**
 * What a proposal sent from the builder's chat does to the form (spec 6, D9): only the fields it
 * says are written; what it leaves out stays. The fields that really changed are marked, and their
 * values before the change are kept so «Deshacer» can put back the ones the person did not touch.
 */
export interface RoutineProposal {
  id: string;
  draft: RoutineDraft;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The recipe the proposal means among the ones this form offers: by its layer, else «Tuya», else the included one. */
function resolveRecipe(p: NonNullable<RoutineDraft['recipe']>, offered: RecipeView[]): RecipeView | undefined {
  if (p.layer) return offered.find((r) => r.layer === p.layer && r.name === p.name);
  return offered.find((r) => r.name === p.name && r.layerKind === 'library') ?? offered.find((r) => r.name === p.name && r.layerKind === 'builtin');
}

const picked = (x: { path: string; folder: boolean } | string): { path: string; folder: boolean } => (typeof x === 'string' ? { path: x, folder: false } : x);

/**
 * A routine's proposal applied, from either panel: the form it writes, `appliedFrom` and `handled`
 * together (one save keeps all three), and nothing touched by hand yet.
 */
export function appliedRoutineDraft(base: RoutineDraftState, proposal: RoutineProposal, offered: RecipeView[] = []): RoutineDraftState {
  const { declined: _was, ...applied } = applyProposal(base, proposal, offered);
  return { ...applied, ...appliedMarks(base, proposal.id) };
}

export function applyProposal(draft: RoutineDraftState, proposal: RoutineProposal, offered: RecipeView[] = []): RoutineDraftState {
  const p = proposal.draft;
  const next: RoutineDraftState = { ...draft, appliedFrom: proposal.id };
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  const changed = new Set<RoutineFormField>();
  const put = <K extends keyof RoutineDraftState>(field: K, value: RoutineDraftState[K], mark: RoutineFormField = field as RoutineFormField) => {
    if (!same(draft[field], value)) { before[mark] = draft[field]; after[mark] = value; changed.add(mark); }
    next[field] = value;
  };
  put('name', p.name);
  put('schedule', p.schedule);
  if (p.notify !== undefined) put('notify', p.notify);
  if (p.missed !== undefined) put('missed', p.missed);
  if (p.model !== undefined) put('model', p.model ?? null);
  if (p.effort !== undefined) put('effort', p.effort ?? null);
  if (p.permissionMode !== undefined) put('permissionMode', p.permissionMode ?? null);
  if (p.where !== undefined) put('where', p.where);
  if (p.assistant !== undefined) put('assistant', p.assistant ?? null);
  // A change that moves its routine to another project (spec 6).
  if (p.projectPath !== undefined) put('projectPath', p.projectPath);
  if (p.kind === 'script') {
    put('kind', 'script');
    put('command', p.command ?? []);
    put('prompt', '');
  } else if (p.recipe) {
    const ref = resolveRecipe(p.recipe, offered);
    put('kind', 'recipe');
    put('recipe', ref ? recipeKeyOf(ref) : `${p.recipe.layer ?? ''}\u0000${p.recipe.name}`);
    put('values', p.recipe.values ?? {});
    put('attachments', (p.recipe.attachments ?? []).map(picked));
    put('indications', p.recipe.indications ?? '');
    put('prompt', '');
  } else {
    put('kind', 'text');
    put('prompt', p.prompt ?? '');
  }
  // The routine it replaces is this proposal's alone (E1): one without it is a new routine, never the
  // last one's again. «Deshacer» puts back the one before, and what was applied before.
  if (p.replaces) next.replaces = p.replaces;
  else delete next.replaces;
  const prev = { ...(draft.replaces ? { replaces: draft.replaces } : {}), ...(draft.appliedFrom ? { appliedFrom: draft.appliedFrom } : {}) };
  return {
    ...next,
    changed: [...changed],
    undo: changed.size || draft.replaces !== next.replaces ? { proposalId: proposal.id, before, after, prev } : draft.undo,
  };
}

/**
 * «Deshacer» the last change: each field whose value is still the one the assistant put goes back to
 * what it was before; one the person edited meanwhile is left. Returns the fields put back, for the
 * line a reader hears.
 */
export function undoChange(draft: RoutineDraftState): { draft: RoutineDraftState; undone: RoutineFormField[] } {
  const u = draft.undo;
  if (!u?.after) return { draft, undone: [] };
  const next: RoutineDraftState = { ...draft };
  const undone: RoutineFormField[] = [];
  for (const [field, before] of Object.entries(u.before)) {
    const key = field as keyof RoutineDraftState & RoutineFormField;
    if (!same(draft[key], u.after[field])) continue;
    (next as unknown as Record<string, unknown>)[key] = before;
    undone.push(field as RoutineFormField);
  }
  next.changed = (draft.changed ?? []).filter((f) => !undone.includes(f as RoutineFormField));
  next.undo = undefined;
  // What the proposal replaced goes back too (E1), and the undone proposal is never applied again by
  // itself: it counts as said no to.
  if (u.prev) {
    if (u.prev.replaces) next.replaces = u.prev.replaces; else delete next.replaces;
    if (u.prev.appliedFrom) next.appliedFrom = u.prev.appliedFrom; else delete next.appliedFrom;
    Object.assign(next, declinedMarks(draft, u.proposalId));
  }
  return { draft: next, undone };
}

/** The server's field paths (after `barePath`) as the routine form names them. */
export const ROUTINE_SERVER_FIELDS: Record<string, string> = {
  name: 'name', prompt: 'prompt', command: 'command', recipe: 'recipe', schedule: 'schedule',
  notify: 'notify', missed: 'missed', where: 'where', model: 'model', effort: 'effort',
  permissionMode: 'permissionMode', assistant: 'assistant', 'recipe.values': 'values', values: 'values',
};

/** The fields a 400 names, as the routine form shows them, or the paths without a place. */
export const routineServerErrors = (error: unknown, tr: T): { fields: Partial<Record<RoutineFormField, string>>; general: string[] } => {
  const fields = fieldsOf(error);
  if (!fields.length) return { fields: {}, general: [] };
  const got = errorsFor(fields, tr, ROUTINE_SERVER_FIELDS);
  return { fields: got.byField as Partial<Record<RoutineFormField, string>>, general: got.general };
};

/** The field's own words, the same the form shows (never its internal name). */
export function fieldLabel(field: RoutineFormField, tr: T): string {
  switch (field) {
    case 'name': return tr('routines.editForm.name');
    case 'kind': return tr('routines.new.what');
    case 'prompt': return tr('routines.new.promptLabel');
    case 'recipe': return tr('recipes.run.recipe');
    case 'values': case 'attachments': case 'indications': return tr('builder.change.recipeData');
    case 'command': return tr('builder.command');
    case 'schedule': return tr('routines.when');
    case 'notify': return tr('routines.notify');
    case 'missed': return tr('routines.missed');
    case 'model': return tr('routines.model');
    case 'effort': return tr('effortPicker.effort');
    case 'permissionMode': return tr('routines.perms');
    case 'where': return tr('routines.where');
    case 'assistant': return tr('builder.change.assistant');
    case 'projectPath': return tr('routines.templates.project');
  }
}

/** What «Crear»/«Guardar»/«Probar» need before they can leave the screen. */
export const neededFields = (d: RoutineDraftState, kind: 'text' | 'recipe' | 'script', hasRecipe: boolean): RoutineFormField[] => [
  ...(!d.name.trim() ? ['name' as const] : []),
  ...(kind === 'text' && !d.prompt.trim() ? ['prompt' as const] : []),
  ...(kind === 'recipe' && !hasRecipe ? ['recipe' as const] : []),
  ...(kind === 'script' && !d.command?.length ? ['command' as const] : []),
];

/** Why a field stops the save, in its own words (the note that goes next to it). */
export const fieldError = (field: RoutineFormField, tr: T): string => {
  switch (field) {
    case 'name': return tr('builder.form.name');
    case 'prompt': return tr('builder.form.prompt');
    case 'recipe': return tr('builder.form.recipe');
    case 'command': return tr('builder.form.command');
    case 'schedule': return tr('builder.form.schedule');
    default: return '';
  }
};

/** The fields of a change as the person reads them, one after another. */
/** The form's own order, so a list of changes reads as the form does. */
const FORM_ORDER: RoutineFormField[] = ['projectPath', 'name', 'kind', 'prompt', 'recipe', 'values', 'attachments', 'indications', 'command', 'schedule', 'notify', 'missed', 'assistant', 'model', 'effort', 'permissionMode', 'where'];
export const labelsOf = (fields: readonly RoutineFormField[], tr: T): string =>
  [...new Set([...new Set(fields)].sort((a, b) => FORM_ORDER.indexOf(a) - FORM_ORDER.indexOf(b)).map((f) => fieldLabel(f, tr)))].join(', ');

/** The form as the builder's route takes it (the server's `BuilderRoutineForm`), as JSON. */
export interface BuilderFormPayload {
  projectPath: string; name: string; kind: 'text' | 'recipe' | 'script'; prompt?: string;
  recipe?: { layer?: string; name: string; values: Record<string, string>; attachments: { path: string; folder: boolean }[]; indications?: string };
  command?: string[]; schedule: string; notify: 'problems' | 'files' | 'always'; missed: 'once' | 'skip';
  model?: string; effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max'; permissionMode?: 'default' | 'acceptEdits' | 'auto' | 'bypassPermissions'; where: 'main' | 'worktree'; assistant?: 'claude-code' | 'opencode';
}
export function formOf(d: RoutineDraftState, o: { worktree?: boolean } = {}): BuilderFormPayload {
  const sep = d.recipe.indexOf('\u0000');
  const layer = sep >= 0 ? d.recipe.slice(0, sep) : '';
  const name = sep >= 0 ? d.recipe.slice(sep + 1) : '';
  return {
    projectPath: d.projectPath,
    name: d.name,
    kind: d.kind,
    ...(d.kind === 'text' ? { prompt: d.prompt } : {}),
    ...(d.kind === 'recipe' && name
      ? { recipe: { ...(layer ? { layer } : {}), name, values: d.values, attachments: d.attachments, ...(d.indications.trim() ? { indications: d.indications.trim() } : {}) } }
      : {}),
    ...(d.kind === 'script' ? { command: d.command ?? [] } : {}),
    schedule: d.schedule,
    notify: d.notify,
    missed: d.missed,
    // The server's form takes absent, never null, for these.
    ...(d.model ? { model: d.model } : {}),
    ...(d.effort ? { effort: d.effort as BuilderFormPayload['effort'] } : {}),
    ...(d.permissionMode ? { permissionMode: d.permissionMode as BuilderFormPayload['permissionMode'] } : {}),
    // A project that offers no worktree runs in its own folder, even before the screen notices.
    where: o.worktree === false ? 'main' : d.where,
    ...(d.assistant ? { assistant: d.assistant } : {}),
  };
}

/** The same for «Crear»/«Guardar»: a script's order never travels from the page (its proposal has it). */
export function saveFormOf(d: RoutineDraftState, o: { worktree?: boolean } = {}): BuilderFormPayload {
  const { command: _command, ...rest } = formOf(d, o);
  return rest;
}

/** The form of the tab's draft, as the local form's state (the server's `AutomationForm`). */
export function draftOfAutomation(form: import('../../../src/shared/api.ts').AutomationForm | null | undefined, projectPath: string): RoutineDraftState {
  const base: RoutineDraftState = {
    v: 2, projectPath, name: '', kind: 'text', prompt: '', recipe: '', values: {}, attachments: [], indications: '',
    // «Cuándo» starts unchosen: the person or the assistant picks it (spec 6, piece 2).
    schedule: '', notify: 'files', missed: 'once', model: null, effort: null, permissionMode: null, where: 'main', assistant: null,
  };
  if (!form) return base;
  const r = form.recipe;
  return {
    ...base,
    projectPath: form.projectPath || projectPath,
    name: form.name ?? '',
    kind: form.kind,
    prompt: form.prompt ?? '',
    recipe: r ? `${r.layer ?? ''}\u0000${r.name}` : '',
    values: { ...(r?.values ?? {}) },
    attachments: (r?.attachments ?? []) as RoutineDraftState['attachments'],
    indications: r?.indications ?? '',
    command: form.command ?? [],
    schedule: form.schedule,
    notify: form.notify ?? 'files',
    missed: form.missed ?? 'once',
    model: form.model ?? null,
    effort: (form.effort ?? null) as RoutineDraftState['effort'],
    permissionMode: (form.permissionMode ?? null) as RoutineDraftState['permissionMode'],
    where: form.where ?? 'main',
    assistant: form.assistant ?? null,
    appliedFrom: undefined,
  };
}
