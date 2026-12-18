import type { T } from '../shared/i18n/t.ts';
import { blockEnd, blockOpen, neutralizeBlockEnd } from '../shared/builder-text.ts';

export { neutralizeBlockEnd };
import type { AutomationKind, BuilderRoutineForm, PieceForm } from './builders.ts';
import { ASSISTANT_NAMES } from '../shared/assistants.ts';

/**
 * The message a builder's session gets with each turn (spec 6, D5). The server composes it: what the
 * person wrote and the form go as blocks of data with a nonce (never read as instructions), then the
 * form in JSON and what changed by hand. Pure: the translator and the nonce come in.
 */
export interface ComposeBuilderMessage {
  tr: T;
  /** What the person wrote, as the page sent it. */
  text: string;
  /** The whole form only when it changed since the last message; absent, a line says it did not. */
  form?: BuilderRoutineForm | PieceForm;
  /** What the draft makes: the reminder names its own tool (absent: a routine). */
  kind?: AutomationKind;
  /** A change of a recipe or skill of «Tuya»: named in the data, like a routine's id. */
  piece?: { kind: 'recipe' | 'skill'; name: string } | null;
  /** One per message: it makes the closing marks impossible to guess from the person's text. */
  nonce: string;
  routineName?: string | null;
  routineId?: string | null;
  /** What the person changed by hand since the last message, and the saved routine's changes. */
  userChanged?: readonly string[];
  savedChanged?: readonly string[];
}


/** JSON as data: no `<` in it, so it can never close the block (it reads the same after parsing). */
const escapeForBlock = (json: string): string => json.replace(/</g, '\\u003c');

export function composeBuilderMessage({ tr, text, form, kind = 'routine', piece, nonce, routineName, routineId, userChanged = [], savedChanged = [] }: ComposeBuilderMessage): string {
  // Everything that is data — the form, the routine it is about and what changed — goes in the
  // block; the instructions name none of it.
  const data = {
    ...(routineId ? { routine: { id: routineId, name: routineName ?? '' } } : {}),
    ...(piece ? { piece: { kind: piece.kind, name: piece.name } } : {}),
    ...(form ? { form } : {}),
    ...(userChanged.length ? { userChanged } : {}),
    ...(savedChanged.length ? { savedChanged } : {}),
  };
  const parts = [
    blockOpen('battuta-user', nonce),
    neutralizeBlockEnd(text, nonce),
    blockEnd(nonce),
    '',
  ];
  if (form) {
    parts.push(
      tr('builder.prompt.formHead'),
      blockOpen('battuta-form', nonce),
      escapeForBlock(JSON.stringify(data, null, 2)),
      blockEnd(nonce),
      '',
    );
  } else {
    parts.push(tr('builder.prompt.formUnchanged', { nonce }));
  }
  parts.push(tr(kind === 'recipe' ? 'builder.prompt.reminderRecipe' : kind === 'skill' ? 'builder.prompt.reminderSkill' : 'builder.prompt.reminder'));
  return parts.filter((x) => x !== '').join('\n');
}

/** A value as a short line: its words when it is one of a list, else as it is (cut). */
const short = (v: unknown, tr: T): string => {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'object') {
    const o = v as { name?: unknown; values?: unknown };
    if (typeof o.name === 'string') return o.name;
    return tr('builder.change.changed');
  }
  const s = String(v).replace(/\s+/g, ' ').trim();
  return s.length > 80 ? tr('builder.change.changed') : s || '—';
};

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** The labels of the fields the form shows, in the user's words (the same as the form's own). */
const label = (field: string, tr: T): string => {
  switch (field) {
    case 'projectPath': return tr('routines.templates.project');
    case 'name': return tr('routines.editForm.name');
    case 'kind': return tr('routines.new.what');
    case 'prompt': return tr('builder.change.text');
    case 'recipe': return tr('recipes.run.recipe');
    case 'values': case 'attachments': case 'indications': return tr('builder.change.recipeData');
    case 'schedule': return tr('routines.when');
    case 'notify': return tr('routines.notify');
    case 'missed': return tr('routines.missed');
    case 'model': return tr('routines.model');
    case 'effort': return tr('effortPicker.effort');
    case 'permissionMode': return tr('routines.perms');
    case 'where': return tr('routines.where');
    case 'assistant': return tr('builder.change.assistant');
    default: return field;
  }
};

/** The words of a field's value: the modes, the notice and the place as the person sees them. */
const words = (field: string, v: unknown, tr: T): string => {
  if (field === 'kind') return v === 'script' ? tr('builder.change.script') : tr(v === 'recipe' ? 'routines.new.kindRecipe' : 'routines.new.kindText');
  if (field === 'notify' && typeof v === 'string') return tr(v === 'always' ? 'routines.notifyAlways' : v === 'problems' ? 'routines.notifyProblems' : 'routines.notifyFiles');
  if (field === 'missed') return tr(v === 'skip' ? 'routines.missedSkip' : 'routines.missedOnce');
  if (field === 'permissionMode' && typeof v === 'string') return tr(`modes.${v}` as Parameters<T>[0]);
  if (field === 'where') return tr(v === 'worktree' ? 'routines.whereWorktree' : 'routines.whereMain');
  if (field === 'assistant' && typeof v === 'string') return (ASSISTANT_NAMES as Record<string, string>)[v] ?? v;
  return short(v, tr);
};

const ORDER = ['projectPath', 'name', 'kind', 'prompt', 'schedule', 'notify', 'missed', 'model', 'effort', 'permissionMode', 'where', 'assistant'] as const;

/** What changed between two plain forms: a short line per field, in the person's words. */
export function diffForm(before: unknown, after: BuilderRoutineForm, tr: T): string[] {
  const old = before && typeof before === 'object' ? (before as Record<string, unknown>) : null;
  if (!old) return [];
  const now = after as unknown as Record<string, unknown>;
  const lines = ORDER.flatMap((field) => {
    if (same(old[field], now[field])) return [];
    const from = words(field, old[field], tr);
    const to = words(field, now[field], tr);
    return [`${label(field, tr)}: ${from} → ${to}`];
  });
  // The recipe: another one, or the same with its values, files or indications changed (one line).
  const oldRecipe = old.recipe && typeof old.recipe === 'object' ? (old.recipe as Record<string, unknown>) : null;
  const newRecipe = now.recipe && typeof now.recipe === 'object' ? (now.recipe as Record<string, unknown>) : null;
  if (!same(oldRecipe?.layer, newRecipe?.layer) || !same(oldRecipe?.name, newRecipe?.name)) {
    if (oldRecipe || newRecipe) lines.push(`${label('recipe', tr)}: ${words('recipe', oldRecipe, tr)} → ${words('recipe', newRecipe, tr)}`);
  } else if (['values', 'attachments', 'indications'].some((f) => !same(oldRecipe?.[f], newRecipe?.[f]))) {
    lines.push(`${tr('builder.change.recipeData')}: ${tr('builder.change.changed')}`);
  }
  return lines;
}

/** What changed in the saved routine since the last turn (an r- link): a short line per field. */
export function diffRoutine(before: unknown, after: unknown, tr: T): string[] {
  const old = before && typeof before === 'object' ? (before as Record<string, unknown>) : null;
  const now = after && typeof after === 'object' ? (after as Record<string, unknown>) : null;
  if (!old || !now) return [];
  const fields = ['name', 'prompt', 'schedule', 'notify', 'missed', 'model', 'effort', 'permissionMode', 'where', 'assistant', 'recipe'] as const;
  return fields.flatMap((field) => (same(old[field], now[field]) ? [] : [`${label(field, tr)}: ${words(field, old[field], tr)} → ${words(field, now[field], tr)}`]));
}

const PIECE_LABELS = {
  name: 'builder.change.pieceName', title: 'builder.change.pieceTitle', description: 'builder.change.pieceDescription',
  instructions: 'builder.change.pieceInstructions', fields: 'builder.change.pieceFields', needsFiles: 'builder.change.pieceNeedsFiles',
  modelMayUse: 'builder.change.pieceModelMayUse',
} as const;
/**
 * What changed by hand in a recipe's or skill's form since the last message: a short line per field.
 * Long texts and the fields of the form only say they changed (the whole form goes in the block).
 */
export function diffPieceForm(before: unknown, after: PieceForm, tr: T): string[] {
  const old = before && typeof before === 'object' ? (before as Record<string, unknown>) : null;
  if (!old) return [];
  const now = after as unknown as Record<string, unknown>;
  return (Object.keys(PIECE_LABELS) as (keyof typeof PIECE_LABELS)[]).flatMap((field) => {
    if (same(old[field], now[field])) return [];
    const what = tr(PIECE_LABELS[field]);
    if (field === 'name' || field === 'title') return [`${what}: ${short(old[field] ?? '', tr)} → ${short(now[field] ?? '', tr)}`];
    return [`${what}: ${tr('builder.change.changed')}`];
  });
}
