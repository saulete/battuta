/**
 * The routine's form as a draft, kept in this browser so a reload does not lose it. Version 2 has one
 * key per destination (`new`, or the routine it changes), the fields the builder needs and a draft id
 * for a new routine; a version-1 draft becomes the new one and is never lost. Never on the server:
 * another browser does not have it. It goes when the routine is made and when the page's session ends
 * (a 401, api.ts).
 */
export const ROUTINE_DRAFT_PREFIX = 'battuta.routineDraft.';
/** The old, single key (version 1): read once, moved to `v2:new`. */
export const ROUTINE_DRAFT_KEY = 'battuta.routineDraft.v1';

/** Where a draft lives: the new routine's, or the one of a routine being changed. */
export type RoutineDraftWhere = 'new' | `r-${string}`;
export const routineDraftKey = (where: RoutineDraftWhere): string => `${ROUTINE_DRAFT_PREFIX}v2:${where}`;

export interface RoutineDraftState {
  v: 2;
  projectPath: string;
  name: string;
  kind: 'text' | 'recipe' | 'script';
  prompt: string;
  /** `${layer}\u0000${name}` of the chosen recipe, or ''. */
  recipe: string;
  values: Record<string, string>;
  attachments: { path: string; folder: boolean }[];
  indications: string;
  schedule: string;
  notify: 'problems' | 'files' | 'always';
  missed: 'once' | 'skip';
  model: string | null;
  effort: string | null;
  permissionMode: string | null;
  where: 'main' | 'worktree';
  /** Which assistant runs it; null: the first ready, as the server takes it. */
  assistant: 'claude-code' | 'opencode' | null;
  /** The proposal that filled it («Montármela»): after a reload it is taken back without filling again. */
  appliedFrom?: string | undefined;
  /** The fields the person changed by hand since the last proposal filled it: only then does a proposal for another routine ask. */
  touched?: string[];
  /** The routine an applied proposal replaces (D2): saving changes that one. It follows what was applied. */
  replaces?: string;
  /** The builder's link for a new routine; made the first time it is needed. */
  draftId?: string;
  /** A script's order, only shown (the server never takes it from the page). */
  command?: string[];
  /** The routine as it was when the screen opened, to say «ha cambiado mientras editabas». */
  baseline?: unknown;
  /** What the assistant changed, marked in the form; `undo` is the last change's values before it. */
  changed?: string[];
  /** The last change by the assistant: the values before it and the ones it put (to undo only untouched fields). */
  undo?: {
    proposalId: string; before: Record<string, unknown>; after?: Record<string, unknown>;
    /** What the applied proposal replaced besides the fields: the routine it changes and the one applied before (E1). */
    prev?: { replaces?: string; appliedFrom?: string };
  };
  /** Proposals the person said no to (or undid): never applied nor asked again (U1). */
  declined?: string[];
  /** The last proposal the tab dealt with (applied, asked about): never applied by itself again (E2). */
  handled?: string;
  /** Changes applied while «Rutina» was not in front: the number on its tab. */
  unseen?: number;
}

/** The version-1 shape: the same fields, without the builder's and with no script. */
type DraftV1 = Omit<RoutineDraftState, 'v' | 'kind' | 'draftId' | 'command' | 'baseline' | 'changed' | 'undo' | 'unseen'> & { v: 1; kind: 'text' | 'recipe' };

const nullableString = (x: unknown) => x === null || typeof x === 'string';
const attachment = (x: unknown) => !!x && typeof x === 'object' && typeof (x as { path?: unknown }).path === 'string' && typeof (x as { folder?: unknown }).folder === 'boolean';
const strings = (x: unknown): x is Record<string, string> => !!x && typeof x === 'object' && Object.values(x as object).every((v) => typeof v === 'string');
const baseOk = (d: Record<string, unknown>) =>
  typeof d.projectPath === 'string' && typeof d.name === 'string'
  && typeof d.prompt === 'string' && typeof d.recipe === 'string' && strings(d.values)
  && Array.isArray(d.attachments) && d.attachments.every(attachment)
  && nullableString(d.model) && nullableString(d.effort) && nullableString(d.permissionMode)
  && (d.appliedFrom === undefined || typeof d.appliedFrom === 'string')
  && (d.assistant === undefined || d.assistant === null || d.assistant === 'claude-code' || d.assistant === 'opencode')
  && typeof d.indications === 'string' && typeof d.schedule === 'string'
  && ['problems', 'files', 'always'].includes(d.notify as string)
  && (d.missed === 'once' || d.missed === 'skip') && (d.where === 'main' || d.where === 'worktree');

const okV1 = (x: unknown): x is DraftV1 => {
  if (!x || typeof x !== 'object') return false;
  const d = x as Record<string, unknown>;
  return d.v === 1 && (d.kind === 'text' || d.kind === 'recipe') && baseOk(d);
};
const okV2 = (x: unknown): x is RoutineDraftState => {
  if (!x || typeof x !== 'object') return false;
  const d = x as Record<string, unknown>;
  return d.v === 2 && (d.kind === 'text' || d.kind === 'recipe' || d.kind === 'script') && baseOk(d)
    && (d.draftId === undefined || (typeof d.draftId === 'string' && d.draftId.length <= 100))
    && (d.command === undefined || (Array.isArray(d.command) && d.command.every((c) => typeof c === 'string')))
    && (d.changed === undefined || (Array.isArray(d.changed) && d.changed.every((c) => typeof c === 'string')))
    && (d.unseen === undefined || (typeof d.unseen === 'number' && d.unseen >= 0))
    && (d.undo === undefined || (!!d.undo && typeof d.undo === 'object' && typeof (d.undo as { proposalId?: unknown }).proposalId === 'string' && !!((d.undo as { before?: unknown }).before) && typeof (d.undo as { before?: unknown }).before === 'object' && ((d.undo as { after?: unknown }).after === undefined || (!!((d.undo as { after?: unknown }).after) && typeof (d.undo as { after?: unknown }).after === 'object'))));
};

const readKey = (key: string): { raw: string; value: unknown } | null => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    try { return { raw, value: JSON.parse(raw) }; } catch { return { raw, value: null }; }
  } catch { return null; }
};

/**
 * The draft of `where`, or null. A version-1 draft is read once and moved to `v2:new` as it was; a
 * broken one (of either version) is dropped without a word.
 */
export function readRoutineDraft(where: RoutineDraftWhere = 'new'): RoutineDraftState | null {
  const now = readKey(routineDraftKey(where));
  if (now) {
    if (okV2(now.value)) return now.value;
    forgetRoutineDraft(where);
    return null;
  }
  if (where !== 'new') return null;
  const old = readKey(ROUTINE_DRAFT_KEY);
  if (!old) return null;
  if (!okV1(old.value)) { forgetRoutineDraft(); return null; }
  const { v: _v, ...rest } = old.value;
  const next: RoutineDraftState = { ...rest, v: 2 };
  saveRoutineDraft(next);
  try { localStorage.removeItem(ROUTINE_DRAFT_KEY); } catch { /* private mode */ }
  return next;
}

export function saveRoutineDraft(d: RoutineDraftState, where: RoutineDraftWhere = 'new'): void {
  try { localStorage.setItem(routineDraftKey(where), JSON.stringify(d)); } catch { /* private mode, full storage */ }
}

/** One destination's draft, or — with no destination — every draft of this page (also the old key). */
export function forgetRoutineDraft(where?: RoutineDraftWhere): void {
  try {
    if (where) { localStorage.removeItem(routineDraftKey(where)); return; }
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith(ROUTINE_DRAFT_PREFIX)) keys.push(key);
    }
    for (const key of keys) localStorage.removeItem(key);
  } catch { /* private mode */ }
}
