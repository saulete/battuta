import { z } from 'zod';
import type { StoredProposal } from '../proposal-store.ts';
import {
  TASK_BRIEF_MAX, TASK_CRITERIA_MAX, TASK_GROUPS, TASK_PROPOSAL_FIELDS, TASK_PROPOSALS_MAX, TASK_STAGES,
  TASK_TEXT_MAX, type TaskGroup, type TaskProposalChange, type TaskProposalDraft, type TaskProposalField,
  type TaskProposalRemoval, type TaskProposalSnapshot, type TaskProposalView, type TaskView,
} from '../../shared/tasks.ts';
import { cleanTaskBlock, cleanTaskText, TaskError } from './store.ts';

/** The public shape of propose_task: a title, what to deliver, its criteria and why. */
export const ProposeTaskArgs = z.object({
  text: z.string().max(2_000),
  brief: z.string().max(40_000).nullable().optional(),
  criteria: z.string().max(20_000).nullable().optional(),
  why: z.string().max(500).nullable().optional(),
  /** The main task it would be a subtask of; left out for a task of its own. */
  parentId: z.string().min(1).max(200).nullable().optional(),
});

/** The public shape of propose_task_update: which task, the fields to change, and why. */
export const ProposeTaskUpdateArgs = z.object({
  taskId: z.string().min(1).max(200),
  text: z.string().max(2_000).optional(),
  brief: z.string().max(40_000).nullable().optional(),
  criteria: z.string().max(20_000).nullable().optional(),
  project: z.string().max(4_096).nullable().optional(),
  group: z.enum(TASK_GROUPS).optional(),
  why: z.string().max(500).nullable().optional(),
}).refine((a) => a.text !== undefined || a.brief !== undefined || a.criteria !== undefined || a.project !== undefined || a.group !== undefined, { message: 'nothing to change' });

/** The public shape of propose_task_removal: which task, how, and why. */
export const ProposeTaskRemovalArgs = z.object({
  taskId: z.string().min(1).max(200),
  /** `remove` («Quitar») when the task allows it; `discard` («Descartar») keeps its history. */
  mode: z.enum(['remove', 'discard']).optional(),
  why: z.string().max(500).nullable().optional(),
});

export type ProposeTaskError = 'invalid' | 'empty-title';

const ERRORS: Record<ProposeTaskError, string> = {
  invalid: 'The task is not valid: `text` is its one-line title, up to 500 characters; `brief` and `criteria` are text, up to 20,000 and 10,000 characters; `why` is one line.',
  'empty-title': '`text` is empty: write the task\'s title, what must be done.',
};

/** Why a proposal is worth it: one line, trimmed. */
export const taskWhyOf = (why: string | null | undefined): string | null =>
  why?.replace(/\s+/g, ' ').trim().slice(0, 500) || null;

/** What a proposal says, cleaned; null when the title is empty. */
export function taskDraftOf(args: unknown): TaskProposalDraft | ProposeTaskError {
  const a = ProposeTaskArgs.safeParse(args);
  if (!a.success) return 'invalid';
  const text = cleanTaskText(a.data.text).slice(0, TASK_TEXT_MAX);
  if (!text) return 'empty-title';
  return {
    text,
    brief: a.data.brief ? cleanTaskBlock(a.data.brief).slice(0, TASK_BRIEF_MAX) || null : null,
    criteria: a.data.criteria ? cleanTaskBlock(a.data.criteria).slice(0, TASK_CRITERIA_MAX) || null : null,
    why: taskWhyOf(a.data.why),
  };
}

/** One field of a task as a proposal reads it. */
export function taskProposalValue(task: Pick<TaskView, TaskProposalField>, field: TaskProposalField): string | null {
  const value = task[field];
  return value === null || value === undefined || value === '' ? null : value;
}

/** A proposed value, cleaned for its field; `undefined` when it cannot be one. */
function cleanProposalValue(field: TaskProposalField, raw: string | null | undefined): string | null | undefined {
  if (raw === undefined || raw === null) return null;
  if (field === 'text') {
    const text = cleanTaskText(raw).slice(0, TASK_TEXT_MAX);
    return text || undefined;
  }
  if (field === 'group') return (TASK_GROUPS as readonly string[]).includes(raw) ? raw : undefined;
  if (field === 'brief') return cleanTaskBlock(raw).slice(0, TASK_BRIEF_MAX) || null;
  if (field === 'criteria') return cleanTaskBlock(raw).slice(0, TASK_CRITERIA_MAX) || null;
  return cleanTaskBlock(raw).slice(0, 4_096) || null;
}

export type ProposeTaskUpdateError = 'invalid' | 'empty-title' | 'nothing';

const UPDATE_ERRORS: Record<ProposeTaskUpdateError, string> = {
  invalid: 'The change is not valid: `taskId` names a task; give at least one of `text`, `brief`, `criteria`, `project` or `group`; `why` is one line.',
  'empty-title': '`text` is empty: write the task\'s title.',
  nothing: 'Nothing changes: every proposed value is already the task\'s.',
};

/** The changes of a proposal from what the session sent, with the task's current values as before. */
export function taskChangesOf(args: unknown, task: TaskView): TaskProposalChange[] | ProposeTaskUpdateError {
  const a = ProposeTaskUpdateArgs.safeParse(args);
  if (!a.success) return 'invalid';
  const changes: TaskProposalChange[] = [];
  for (const field of TASK_PROPOSAL_FIELDS) {
    const given = a.data[field];
    if (given === undefined) continue;
    const after = cleanProposalValue(field, given);
    if (after === undefined) return field === 'text' ? 'empty-title' : 'invalid';
    const before = taskProposalValue(task, field);
    if (after === before) continue;
    changes.push({ field, before, after });
  }
  return changes.length ? changes : 'nothing';
}

/** What a removal proposal asks, cleaned; `null` when the arguments are not valid. */
export function taskRemovalOf(args: unknown): { taskId: string; removal: TaskProposalRemoval; why: string | null } | null {
  const a = ProposeTaskRemovalArgs.safeParse(args);
  if (!a.success) return null;
  return { taskId: a.data.taskId, removal: a.data.mode ?? 'remove', why: taskWhyOf(a.data.why) };
}

/** What the session sent, already checked: the proposals list only stores it. */
export type TaskProposalInput =
  | { mode: 'create'; draft: TaskProposalDraft; parentId: string | null; parentText: string | null; parentProject: string | null }
  | { mode: 'update'; taskId: string; taskText: string; changes: TaskProposalChange[]; why: string | null }
  | { mode: 'remove'; taskId: string; taskText: string; removal: TaskProposalRemoval; snapshot: TaskProposalSnapshot; why: string | null };

export interface TaskProposalsDeps {
  newId: () => string;
  now?: () => number;
  /** Writes what waits to disk; «Aceptar» waits for it before making the task. */
  persist?: () => Promise<void>;
}

/** The proposals kept on disk could not be taken off it: no task was made. */
export class TaskProposalStoreError extends Error { constructor() { super('store-failed'); } }

/**
 * propose_task and its siblings (spec 6): a session proposes a task, changes to one, or taking it
 * out, and the person accepts, edits or discards it. Nothing is written to a task until «Aceptar»:
 * the agent never creates, changes or removes one. Kept on disk with the other proposals, so a
 * restart brings its card back.
 */
export class TaskProposals {
  private readonly waiting = new Map<string, TaskProposalView>();
  private readonly launching = new Map<string, { discarded: boolean }>();
  private readonly listeners: (() => void)[] = [];
  private readonly storedListeners: (() => void)[] = [];
  private readonly d: TaskProposalsDeps;

  constructor(d: TaskProposalsDeps) { this.d = d; }

  onChange(fn: () => void): void { this.listeners.push(fn); }
  onStored(fn: () => void): void { this.storedListeners.push(fn); }
  private published(): void { for (const fn of this.listeners) fn(); }
  private storedChanged(): void { for (const fn of this.storedListeners) fn(); }
  private changed(): void { this.published(); this.storedChanged(); }

  list(): TaskProposalView[] { return [...this.waiting.values()]; }
  proposal(id: string): TaskProposalView | null { return this.waiting.get(id) ?? null; }

  /** What is kept on disk: every proposal still waiting. An old create is still written as one. */
  stored(): StoredProposal[] {
    return [...this.waiting.values()].map((p) => ({
      kind: 'task' as const, id: p.id, sessionId: p.sessionId, projectPath: p.projectPath,
      assistant: p.assistant, createdAt: p.createdAt, draft: storedDraftOf(p),
    }));
  }

  /** Brings back what was kept, through the same checks as a proposal; returns how many came back. */
  restore(entries: readonly StoredProposal[]): number {
    let n = 0;
    for (const e of entries) {
      if (e.kind !== 'task' || this.waiting.has(e.id)) continue;
      const proposal = restoredTaskOf(e.draft);
      if (!proposal) continue;
      this.waiting.set(e.id, {
        id: e.id, sessionId: e.sessionId, projectPath: e.projectPath, assistant: e.assistant,
        createdAt: e.createdAt, ...proposal,
      } as TaskProposalView);
      n++;
    }
    if (n) this.changed();
    return n;
  }

  propose(sessionId: string, projectPath: string, assistant: string, input: TaskProposalInput): TaskProposalView {
    const base = { id: this.d.newId(), sessionId, projectPath, assistant, createdAt: this.d.now?.() ?? Date.now() };
    const p = { ...base, ...input } as TaskProposalView;
    this.waiting.set(p.id, p);
    const mine = [...this.waiting.values()].filter((x) => x.sessionId === sessionId).sort((a, b) => a.createdAt - b.createdAt);
    for (const old of mine.slice(0, Math.max(0, mine.length - TASK_PROPOSALS_MAX))) this.waiting.delete(old.id);
    this.changed();
    return p;
  }

  /** Taken for «Aceptar»: it stops waiting only once the person's decision is applied. */
  async accept<T>(id: string, apply: (p: TaskProposalView) => Promise<T>): Promise<{ proposal: TaskProposalView; result: T }> {
    const p = this.waiting.get(id);
    if (!p) throw new TaskError('not-found');
    this.waiting.delete(id);
    const state = { discarded: false };
    this.launching.set(id, state);
    try {
      if (this.d.persist) {
        try { await this.d.persist(); } catch (e) {
          console.error('proposals.json:', e);
          if (!state.discarded) this.waiting.set(id, p);
          this.changed();
          throw new TaskProposalStoreError();
        }
      } else this.storedChanged();
      const result = await apply(p);
      this.published();
      return { proposal: p, result };
    } catch (e) {
      if (e instanceof TaskProposalStoreError) throw e;
      if (!state.discarded) this.waiting.set(id, p);
      this.changed();
      throw e;
    } finally {
      this.launching.delete(id);
    }
  }

  discard(id: string): TaskProposalView {
    const p = this.waiting.get(id);
    if (!p) {
      const l = this.launching.get(id);
      if (l) l.discarded = true;
      throw new TaskError('not-found');
    }
    this.waiting.delete(id);
    this.changed();
    return p;
  }

  /** A session that is deleted or let go takes its proposals with it. */
  dropForSession(sessionId: string): void {
    let any = false;
    for (const [id, p] of this.waiting) if (p.sessionId === sessionId) { this.waiting.delete(id); any = true; }
    if (any) this.changed();
  }
}

/** The payload kept on disk; a create from before this piece has no `mode` and is read as one. */
function storedDraftOf(p: TaskProposalView): Record<string, unknown> {
  if (p.mode === 'create') {
    return { mode: 'create', ...p.draft, parentId: p.parentId, parentText: p.parentText, parentProject: p.parentProject };
  }
  if (p.mode === 'update') return { mode: 'update', taskId: p.taskId, taskText: p.taskText, changes: p.changes, why: p.why };
  return { mode: 'remove', taskId: p.taskId, taskText: p.taskText, removal: p.removal, snapshot: p.snapshot, why: p.why };
}

const StoredChange = z.object({
  field: z.enum(TASK_PROPOSAL_FIELDS),
  before: z.string().nullable(),
  after: z.string().nullable(),
});
const StoredUpdate = z.object({
  mode: z.literal('update'),
  taskId: z.string().min(1).max(200),
  taskText: z.string().max(2_000),
  why: z.string().max(500).nullable().optional(),
  changes: z.array(StoredChange).min(1).max(TASK_PROPOSAL_FIELDS.length),
});
const StoredSnapshot = z.object({
  text: z.string().max(2_000),
  brief: z.string().max(40_000).nullable(),
  criteria: z.string().max(20_000).nullable(),
  project: z.string().max(4_096).nullable(),
  group: z.enum(TASK_GROUPS),
  stage: z.enum(TASK_STAGES),
});
const StoredRemove = z.object({
  mode: z.literal('remove'),
  taskId: z.string().min(1).max(200),
  taskText: z.string().max(2_000),
  removal: z.enum(['remove', 'discard']),
  snapshot: StoredSnapshot,
  why: z.string().max(500).nullable().optional(),
});
const StoredCreate = z.object({
  mode: z.literal('create').optional(),
  text: z.string().max(2_000),
  brief: z.string().max(40_000).nullable().optional(),
  criteria: z.string().max(20_000).nullable().optional(),
  why: z.string().max(500).nullable().optional(),
  parentId: z.string().min(1).max(200).nullable().optional(),
  parentText: z.string().max(500).nullable().optional(),
  parentProject: z.string().max(4_096).nullable().optional(),
});

type Restored = TaskProposalInput;

/** A snapshot brought back as the task's canonical values; null when one of them cannot be read. */
function restoredSnapshot(s: z.infer<typeof StoredSnapshot>): TaskProposalSnapshot | null {
  const text = cleanTaskText(s.text).slice(0, TASK_TEXT_MAX);
  if (!text) return null;
  return {
    text,
    brief: s.brief ? cleanTaskBlock(s.brief).slice(0, TASK_BRIEF_MAX) || null : null,
    criteria: s.criteria ? cleanTaskBlock(s.criteria).slice(0, TASK_CRITERIA_MAX) || null : null,
    project: s.project ? cleanTaskBlock(s.project).slice(0, 4_096) || null : null,
    group: s.group,
    stage: s.stage,
  };
}

/** What a stored draft says, through the same checks as a proposal; null when it is not one. */
function restoredTaskOf(draft: Record<string, unknown>): Restored | null {
  if (draft.mode === 'update') {
    const a = StoredUpdate.safeParse(draft);
    if (!a.success) return null;
    const seen = new Set<TaskProposalField>();
    const changes: TaskProposalChange[] = [];
    for (const c of a.data.changes) {
      if (seen.has(c.field)) return null;
      seen.add(c.field);
      const after = cleanProposalValue(c.field, c.after);
      if (after === undefined) return null;
      changes.push({ field: c.field, before: c.before, after });
    }
    const taskText = cleanTaskText(a.data.taskText).slice(0, TASK_TEXT_MAX);
    if (!taskText || !changes.length) return null;
    return { mode: 'update', taskId: a.data.taskId, taskText, changes, why: taskWhyOf(a.data.why) };
  }
  if (draft.mode === 'remove') {
    const a = StoredRemove.safeParse(draft);
    if (!a.success) return null;
    const taskText = cleanTaskText(a.data.taskText).slice(0, TASK_TEXT_MAX);
    const snapshot = restoredSnapshot(a.data.snapshot);
    if (!taskText || !snapshot) return null;
    return { mode: 'remove', taskId: a.data.taskId, taskText, removal: a.data.removal, snapshot, why: taskWhyOf(a.data.why) };
  }
  const a = StoredCreate.safeParse(draft);
  if (!a.success) return null;
  const created = taskDraftOf(a.data);
  if (typeof created === 'string') return null;
  return {
    mode: 'create', draft: created,
    parentId: a.data.parentId ?? null,
    parentText: a.data.parentText ? cleanTaskText(a.data.parentText).slice(0, TASK_TEXT_MAX) || null : null,
    parentProject: a.data.parentProject ? cleanTaskBlock(a.data.parentProject).slice(0, 4_096) || null : null,
  };
}
