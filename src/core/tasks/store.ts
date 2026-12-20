import { randomUUID } from 'node:crypto';
import { DataStoreError, STORE_IN_VALUES_MAX, STORE_QUERY_LIMIT_MAX, type DataStore, type StoreContext, type StoreFilter, type StoreOp, type StoreOrder, type StoreRecord, type StoreSpaceSpec } from '../data-store.ts';
import type { Actor } from '../access.ts';
import { personActor } from './access.ts';
import {
  TASK_CHILDREN_MAX, TASK_DELIVERY_FILES_MAX, TASK_EVENT_ACTIONS, TASK_GROUPS, TASK_STAGES, TASK_TEXT_MAX, TASKS_DONE_SHOWN, TASKS_OPEN_MAX, TASK_EVENTS_MAX,
  type TaskDeliveryFile, type TaskDeliveryView, type TaskEditChangeView, type TaskEventAction, type TaskEventView, type TaskGroup, type TaskOldMatchesView, type TaskOldSearchFilters, type TaskStage, type TaskView, type TasksView,
  taskEventNote,
} from '../../shared/tasks.ts';
import { oldSearchMatches, oldSearchScansDiscarded, oldSearchScansDone } from './old-search.ts';
import { editChangeMarks, editChangeOf, editChangeView } from './edit-history.ts';

/**
 * Tareas (spec 6) in the data store, the same on SQLite and Postgres. A task is of whoever writes
 * it: the store keeps its owner and never returns another person's rows. It is not `rebuild`:
 * nothing could download it again, so it goes in the backup and comes back with a restore.
 *
 * Two spaces: `tasks.items` (the task) and `tasks.events` (one row per action: who, when, what).
 * `stage` is the only source of where a task stands; `done` stays as a derived flag for a page
 * from before stages, and a row written by it is read as Hecha or Backlog.
 */
export const TASKS_SPACE = 'tasks.items';
export const TASKS_EVENTS_SPACE = 'tasks.events';
export const TASKS_SPEC: StoreSpaceSpec = {
  name: TASKS_SPACE,
  fields: {
    text: { type: 'text' },
    group: { type: 'text', index: true },
    done: { type: 'boolean', index: true },
    doneAt: { type: 'time', index: true },
    placedAt: { type: 'time', index: true },
    // From the loop of the task (this piece): all of them absent in a row from before.
    stage: { type: 'text', index: true },
    project: { type: 'text', index: true },
    assistant: { type: 'text' },
    model: { type: 'text' },
    brief: { type: 'text' },
    criteria: { type: 'text' },
    sessionId: { type: 'text', index: true },
    // The session it came from when the person converted one or accepted a proposal.
    originSessionId: { type: 'text', index: true },
    parentId: { type: 'text', index: true },
    // The idempotence key of «Empezar», and why the last start failed.
    startKey: { type: 'text' },
    startError: { type: 'text' },
    // What it delivered: summary and files, one JSON text. The session's snapshot is not kept.
    delivery: { type: 'text' },
    // The last session event seen, so the same idle does not write the history again.
    agentNote: { type: 'text' },
    // It has more than the mark: one event of a start, a delivery or a review. The list does not
    // need one query per task to know it.
    history: { type: 'boolean', index: true },
  },
};
export const TASKS_EVENTS_SPEC: StoreSpaceSpec = {
  name: TASKS_EVENTS_SPACE,
  fields: {
    taskId: { type: 'text', index: true },
    action: { type: 'text' },
    at: { type: 'time', index: true },
    note: { type: 'text' },
    actorKind: { type: 'text' },
    actorId: { type: 'text' },
    actorFor: { type: 'text' },
    // A `created` event whose text a session wrote: with its tool, or a proposal the person
    // accepted. Old rows have none; the actor says it for the ones a session created.
    bySession: { type: 'boolean' },
    // An `edited` event: the long fields as they were and as they became (edit-history.ts). Old rows have none.
    change: { type: 'text' },
  },
};

export type TaskErrorCode =
  | 'empty' | 'too-long' | 'not-found' | 'session-not-found' | 'too-many' | 'has-history'
  | 'project-required' | 'not-startable' | 'start-failed' | 'not-in-review'
  | 'forbidden' | 'no-delivery' | 'note-required' | 'team-off' | 'restore-expired'
  | 'has-children' | 'too-deep' | 'too-many-children' | 'too-many-running' | 'open-children'
  | 'not-container' | 'project-inherited' | 'stale' | 'invalid-field' | 'cancelled';
export class TaskError extends Error {
  readonly code: TaskErrorCode;
  /** The named error of the session behind it (`assistant-unavailable`, `bad-folder`, …). */
  readonly detail?: string;
  constructor(code: TaskErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'TaskError';
    this.code = code;
    if (detail) this.detail = detail;
  }
}

/** One line: line breaks and other control characters become spaces, the ends trimmed. */
export function cleanTaskText(text: string): string {
  return text.replace(/[\u0000-\u001f\u007f\p{Zl}\p{Zp}]+/gu, ' ').replace(/ {2,}/g, ' ').trim();
}

/** Text that may keep its line breaks (a brief, a note): control characters become spaces, the ends trimmed. */
export function cleanTaskBlock(text: string): string {
  return text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

/** The files of a delivery: only what the session actually handed over, as the register has them. */
export const filesOf = (files: readonly TaskDeliveryFile[]): TaskDeliveryFile[] => {
  const seen = new Set<string>();
  return files.flatMap((f) => {
    if (!f.path.trim()) return [];
    const id = f.id ? f.id.slice(0, 80) : null;
    const sessionId = f.sessionId ? f.sessionId.slice(0, 80) : null;
    const key = id ?? f.path;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{
      id, sessionId,
      path: f.path.trim().slice(0, 4_096),
      name: f.name ? f.name.trim().slice(0, 500) : null,
      caption: f.caption ? f.caption.trim().slice(0, 2_000) : null,
    }];
  }).slice(0, TASK_DELIVERY_FILES_MAX);
};

const isGroup = (v: unknown): v is TaskGroup => (TASK_GROUPS as readonly unknown[]).includes(v);
const isStage = (v: unknown): v is TaskStage => (TASK_STAGES as readonly unknown[]).includes(v);

/** The stage a row says: its own, or the one its old `done` means. */
export function stageOf(d: Record<string, unknown>): TaskStage {
  if (isStage(d.stage)) return d.stage;
  return d.done === true ? 'done' : 'backlog';
}

export class TaskStore {
  private readonly store: DataStore;
  private readonly person: { id: string; name: string };
  private readonly now: () => number;
  private readonly newId: () => string;
  private opening: Promise<void> | null = null;

  constructor(o: { store: DataStore; person: { id: string; name: string }; now?: () => number; newId?: () => string }) {
    this.store = o.store;
    this.person = { ...o.person };
    this.now = o.now ?? Date.now;
    this.newId = o.newId ?? randomUUID;
  }

  /** The context of a call: the person that owns the data, and who acts (the person or their session). */
  private ctx(actor: Actor): StoreContext {
    return { person: { ...this.person }, actor: { kind: actor.kind, id: actor.id, ...(actor.for ? { for: actor.for } : {}) } as StoreContext['actor'] };
  }

  /** The spaces are opened on first use, so a Battuta whose person never opens Tareas makes no store file. */
  private open(): Promise<void> {
    this.opening ??= Promise.all([this.store.open(TASKS_SPEC), this.store.open(TASKS_EVENTS_SPEC)]).then(() => undefined).catch((e: unknown) => { this.opening = null; throw e; });
    return this.opening;
  }

  async list(actor: Actor = personActor(this.person)): Promise<TasksView> {
    await this.open();
    const ctx = this.ctx(actor);
    // Rows from before stages have `stage` null: their own read, or a thousand discarded ones would
    // fill the open list and hide the one that is open.
    const [legacy, active, done, count, discarded] = await this.store.batch(ctx, [
      { op: 'find', space: TASKS_SPACE, query: { where: [{ field: 'done', op: 'eq', value: false }, { field: 'stage', op: 'null' }], order: [{ field: 'placedAt', desc: true }, { field: 'id', desc: true }], limit: TASKS_OPEN_MAX } },
      { op: 'find', space: TASKS_SPACE, query: { where: [{ field: 'done', op: 'eq', value: false }, { field: 'stage', op: 'in', value: ['backlog', 'running', 'waiting', 'review'] }], order: [{ field: 'placedAt', desc: true }, { field: 'id', desc: true }], limit: TASKS_OPEN_MAX } },
      { op: 'find', space: TASKS_SPACE, query: { where: [{ field: 'done', op: 'eq', value: true }], order: [{ field: 'doneAt', desc: true }, { field: 'id', desc: true }], limit: TASKS_DONE_SHOWN } },
      { op: 'count', space: TASKS_SPACE, count: { where: [{ field: 'done', op: 'eq', value: true }] } },
      { op: 'find', space: TASKS_SPACE, query: { where: [{ field: 'stage', op: 'eq', value: 'discarded' }], order: [{ field: 'doneAt', desc: true }, { field: 'placedAt', desc: true }, { field: 'id', desc: true }], limit: TASKS_DONE_SHOWN } },
    ]);
    const open = [...records(legacy), ...records(active)]
      .sort((a, b) => (Number(b.data.placedAt ?? b.createdAt) - Number(a.data.placedAt ?? a.createdAt)) || (a.id < b.id ? 1 : -1))
      .slice(0, TASKS_OPEN_MAX);
    const doneRows = records(done);
    const discardedRows = records(discarded);
    const stats = await this.childStats([...open, ...doneRows, ...discardedRows].map((r) => r.id), actor);
    const written = await this.writtenBySession([...open, ...doneRows, ...discardedRows].map((r) => r.id), actor);
    const shown = (r: StoreRecord): TaskView => withStats({ ...viewOf(r), createdBySession: written.has(r.id) }, stats.get(r.id));
    return {
      open: open.map(shown),
      done: doneRows.map(shown),
      doneCount: count && 'count' in count ? count.count : 0,
      discarded: discardedRows.map(shown),
    };
  }

  /**
   * The done and discarded tasks the list did not load (`TASKS_DONE_SHOWN` newest of each), found
   * by the same words and filters as the loaded table. It scans the indexed stage and date order
   * in pages, skipping the loaded rows by offset, and returns the newest matches plus their total.
   */
  async searchOlder(query: string, filters: TaskOldSearchFilters = {}, actor: Actor = personActor(this.person), signal?: AbortSignal): Promise<TaskOldMatchesView> {
    await this.open();
    const stop = (): void => { if (signal?.aborted) throw new TaskError('cancelled'); };
    stop();
    if (!query.trim()) return { items: [], total: 0 };
    const ctx = this.ctx(actor);
    const scan = async (where: StoreFilter[], order: StoreOrder[]): Promise<TaskView[]> => {
      const out: TaskView[] = [];
      for (let offset = TASKS_DONE_SHOWN; ;) {
        stop();
        const rows = await this.store.find(ctx, TASKS_SPACE, { where, order, offset, limit: STORE_QUERY_LIMIT_MAX });
        stop();
        out.push(...rows.map(viewOf));
        if (rows.length < STORE_QUERY_LIMIT_MAX) break;
        offset += rows.length;
      }
      return out;
    };
    const rows: TaskView[] = [];
    if (oldSearchScansDone(filters)) rows.push(...await scan([{ field: 'done', op: 'eq', value: true }], [{ field: 'doneAt', desc: true }, { field: 'id', desc: true }]));
    if (oldSearchScansDiscarded(filters)) rows.push(...await scan([{ field: 'stage', op: 'eq', value: 'discarded' }], [{ field: 'doneAt', desc: true }, { field: 'placedAt', desc: true }, { field: 'id', desc: true }]));
    stop();
    const found = oldSearchMatches(rows, query, filters);
    const [stats, written] = await Promise.all([
      this.childStats(found.items.map((t) => t.id), actor),
      this.writtenBySession(found.items.map((t) => t.id), actor),
    ]);
    stop();
    return {
      total: found.total,
      items: found.items.map((t) => withStats({ ...t, createdBySession: written.has(t.id) }, stats.get(t.id))),
    };
  }

  /**
   * The tasks of these rows whose text a session wrote, in grouped reads of their `created` events:
   * at most one query per 200 tasks, never one per task. An old event with no `bySession` still says
   * it when its actor was a session; one whose event is gone, or that cannot be read, is not marked.
   */
  private async writtenBySession(ids: readonly string[], actor: Actor): Promise<Set<string>> {
    const out = new Set<string>();
    const unique = [...new Set(ids)];
    for (let base = 0; base < unique.length; base += STORE_IN_VALUES_MAX) {
      const rows = await this.store.find(this.ctx(actor), TASKS_EVENTS_SPACE, {
        where: [
          { field: 'taskId', op: 'in', value: unique.slice(base, base + STORE_IN_VALUES_MAX) },
          { field: 'action', op: 'eq', value: 'created' },
        ],
        limit: STORE_IN_VALUES_MAX,
      });
      for (const row of rows) {
        const d = row.data as { taskId?: unknown; bySession?: unknown; actorKind?: unknown };
        if (typeof d.taskId === 'string' && (d.bySession === true || d.actorKind === 'session')) out.add(d.taskId);
      }
    }
    return out;
  }

  /**
   * How many slices each of these tasks holds, derived from the rows every time (never a stored
   * counter): discarded slices are out of the progress, but still make the task a feature. It reads
   * the slices in pages, and none at all in the common case of no feature.
   */
  private async childStats(parentIds: readonly string[], actor: Actor): Promise<Map<string, { total: number; done: number; all: number }>> {
    const out = new Map<string, { total: number; done: number; all: number }>();
    if (!parentIds.length) return out;
    const wanted = new Set(parentIds);
    await this.open();
    for (let offset = 0; ;) {
      const rows = await this.store.find(this.ctx(actor), TASKS_SPACE, {
        where: [{ field: 'parentId', op: 'not-null' }],
        order: [{ field: 'id' }],
        limit: 1_000,
        offset,
      });
      for (const row of rows) {
        const task = viewOf(row);
        if (!task.parentId || !wanted.has(task.parentId)) continue;
        const stats = out.get(task.parentId) ?? { total: 0, done: 0, all: 0 };
        stats.all++;
        if (task.stage !== 'discarded') {
          stats.total++;
          if (task.stage === 'done') stats.done++;
        }
        out.set(task.parentId, stats);
      }
      if (rows.length < 1_000) break;
      offset += rows.length;
    }
    return out;
  }

  /**
   * The sessions of the slices in progress, one entry per slice; null when it lost its link. A slice
   * without a project and without a session cannot take room: it is not counted here.
   */
  async runningChildSessions(actor: Actor): Promise<(string | null)[]> {
    await this.open();
    const rows = await this.store.find(this.ctx(actor), TASKS_SPACE, {
      where: [
        { field: 'parentId', op: 'not-null' },
        { field: 'stage', op: 'in', value: ['running', 'waiting'] },
      ],
    });
    return rows.flatMap((r) => {
      const data = r.data as { sessionId?: unknown; project?: unknown };
      if (!data.sessionId && !data.project) return [];
      return [typeof data.sessionId === 'string' ? data.sessionId : null];
    });
  }

  /** The slices of a feature, oldest first; a slice has no slices of its own. */
  async childrenOf(parentId: string, actor: Actor): Promise<TaskView[]> {
    await this.open();
    const rows = await this.store.find(this.ctx(actor), TASKS_SPACE, {
      where: [{ field: 'parentId', op: 'eq', value: parentId }],
      order: [{ field: 'createdAt' }, { field: 'id' }],
      limit: TASK_CHILDREN_MAX,
    });
    const written = await this.writtenBySession(rows.map((r) => r.id), actor);
    return rows.map((r) => ({ ...viewOf(r), createdBySession: written.has(r.id) }));
  }

  private async enriched(row: StoreRecord, actor: Actor): Promise<TaskView> {
    const [slices, written] = await Promise.all([
      this.childrenOf(row.id, actor),
      this.writtenBySession([row.id], actor),
    ]);
    const active = slices.filter((s) => s.stage !== 'discarded');
    return withStats({ ...viewOf(row), createdBySession: written.has(row.id) }, slices.length
      ? { total: active.length, done: active.filter((s) => s.stage === 'done').length, all: slices.length }
      : undefined);
  }

  /** One task, whatever its stage. */
  async one(id: string, actor: Actor): Promise<TaskView | null> {
    await this.open();
    const r = await this.row(id, actor);
    return r ? this.enriched(r, actor) : null;
  }

  /** One task with its history, its slices or its feature, newest first; at most TASK_EVENTS_MAX rows. */
  async detail(id: string, actor: Actor): Promise<{ task: TaskView; events: TaskEventView[]; slices: TaskView[]; parent: TaskView | null } | null> {
    await this.open();
    const r = await this.row(id, actor);
    if (!r) return null;
    const [events, slices, written] = await Promise.all([
      this.events(id, actor), this.childrenOf(id, actor), this.writtenBySession([id], actor),
    ]);
    const base = { ...viewOf(r), createdBySession: written.has(id) };
    const active = slices.filter((s) => s.stage !== 'discarded');
    const task = withStats(base, slices.length
      ? { total: active.length, done: active.filter((s) => s.stage === 'done').length, all: slices.length }
      : undefined);
    const parent = task.parentId ? await this.one(task.parentId, actor) : null;
    return { task, events, slices, parent };
  }

  async events(taskId: string, actor: Actor): Promise<TaskEventView[]> {
    await this.open();
    const rows = await this.store.find(this.ctx(actor), TASKS_EVENTS_SPACE, {
      where: [{ field: 'taskId', op: 'eq', value: taskId }],
      order: [{ field: 'at', desc: true }, { field: 'id', desc: true }],
      limit: TASK_EVENTS_MAX,
    });
    return rows.map(eventOf);
  }

  /** What one `edited` event of this task keeps (edit-history.ts); null for any other, or one from before. */
  async editChange(taskId: string, eventId: string, actor: Actor): Promise<TaskEditChangeView | null> {
    await this.open();
    const rows = await this.store.find(this.ctx(actor), TASKS_EVENTS_SPACE, {
      where: [{ field: 'id', op: 'eq', value: eventId }, { field: 'taskId', op: 'eq', value: taskId }, { field: 'action', op: 'eq', value: 'edited' }],
      limit: 1,
    });
    return rows[0] ? editChangeView(rows[0].data.change) : null;
  }

  /**
   * The last start of a task — `started`, `taken` or `changes` — read with its own query, so a
   * history trimmed to its last events does not hide it; null when there is none (an old row).
   */
  async lastStart(taskId: string, actor: Actor): Promise<TaskEventView | null> {
    await this.open();
    const rows = await this.store.find(this.ctx(actor), TASKS_EVENTS_SPACE, {
      where: [
        { field: 'taskId', op: 'eq', value: taskId },
        { field: 'action', op: 'in', value: ['started', 'taken', 'changes'] },
      ],
      order: [{ field: 'at', desc: true }, { field: 'id', desc: true }],
      limit: 1,
    });
    return rows[0] ? eventOf(rows[0]) : null;
  }

  /** The task a session works on, if it is this person's. */
  async bySession(sessionId: string, actor: Actor): Promise<TaskView | null> {
    await this.open();
    const rows = await this.store.find(this.ctx(actor), TASKS_SPACE, {
      where: [{ field: 'sessionId', op: 'eq', value: sessionId }],
      order: [{ field: 'placedAt', desc: true }],
      limit: 1,
    });
    // A slice has no slices of its own, and a session's task is never a feature: no progress here.
    return rows[0] ? viewOf(rows[0]) : null;
  }

  /** The task that came from a session, after «Pedir cambios» moved its current link to another one. */
  async byOriginSession(sessionId: string, actor: Actor): Promise<TaskView | null> {
    await this.open();
    const rows = await this.store.find(this.ctx(actor), TASKS_SPACE, {
      where: [{ field: 'originSessionId', op: 'eq', value: sessionId }],
      order: [{ field: 'placedAt', desc: true }],
      limit: 1,
    });
    return rows[0] ? viewOf(rows[0]) : null;
  }

  /** The key «Empezar» was last asked with, so a lost answer or a second tab never opens another. */
  async startKey(id: string, actor: Actor): Promise<string | null> {
    const r = await this.row(id, actor);
    const v = r?.data.startKey;
    return typeof v === 'string' && v ? v : null;
  }

  /** The last session event written in the row, so the same idle is not written to the history twice. */
  async marker(id: string, actor: Actor): Promise<string | null> {
    const r = await this.row(id, actor);
    const v = r?.data.agentNote;
    return typeof v === 'string' && v ? v : null;
  }

  /**
   * A new task. `stage` and `group` are for Deshacer of «Quitar», which writes it again as it was;
   * `done` is kept in step with the stage for a page from before stages.
   */
  async add(text: string, o: {
    /** Only «Deshacer» brings a row back with its own id; a new task gets one from the store. */
    id?: string;
    group?: TaskGroup; done?: boolean; stage?: TaskStage; project?: string | null; brief?: string | null;
    criteria?: string | null; assistant?: string | null; model?: string | null; parentId?: string | null;
    sessionId?: string | null; originSessionId?: string | null; startError?: string | null;
    /** The text was written by a session: the `created` event says so, without changing its actor. */
    textBySession?: boolean;
  } = {}, actor: Actor = personActor(this.person)): Promise<TaskView> {
    const clean = cleanTaskText(text);
    if (!clean) throw new TaskError('empty');
    if (clean.length > TASK_TEXT_MAX) throw new TaskError('too-long');
    await this.open();
    const stage = o.stage ?? (o.done === true ? 'done' : 'backlog');
    const done = stage === 'done';
    if (!done) await this.roomForOne(actor);
    const at = this.now();
    const id = o.id ?? this.newId();
    const data: Record<string, string | number | boolean | null> = {
      text: clean, group: o.group ?? 'unsorted', stage, done, doneAt: done ? at : null, placedAt: at,
    };
    if (o.project) data.project = o.project;
    if (o.assistant) data.assistant = o.assistant;
    if (o.model) data.model = o.model;
    if (o.brief) data.brief = o.brief;
    if (o.criteria) data.criteria = o.criteria;
    if (o.parentId) data.parentId = o.parentId;
    if (o.sessionId) data.sessionId = o.sessionId;
    if (o.originSessionId) data.originSessionId = o.originSessionId;
    if (o.startError) data.startError = o.startError;
    await this.store.batch(this.ctx(actor), [
      { op: 'insert', space: TASKS_SPACE, records: [{ id, scope: { kind: 'all' }, data }] },
      ...(id ? [this.eventOp(id, 'created', null, actor, at, o.textBySession ?? actor.kind === 'session')] : []),
    ]);
    const row = await this.row(id, actor);
    if (!row) throw new TaskError('not-found');
    return this.enriched(row, actor);
  }

  /** The old store's change, kept for the tests and a page from before stages: group, done. */
  async change(id: string, o: { group?: TaskGroup; done?: boolean }, actor: Actor = personActor(this.person)): Promise<TaskView> {
    await this.open();
    const row = await this.row(id, actor);
    if (!row) throw new TaskError('not-found');
    if (o.done === false && stageOf(row.data) === 'done') await this.roomForOne(actor);
    const fields: Record<string, string | number | boolean | null> = {};
    if (o.group !== undefined) fields.group = o.group;
    if (o.done !== undefined) {
      fields.stage = o.done ? 'done' : 'backlog';
      fields.done = o.done;
      fields.doneAt = o.done ? this.now() : null;
    }
    if (!Object.keys(fields).length) return viewOf(row);
    return this.update(id, fields, { actor, placed: o.group !== undefined || o.done === false || o.done === true, ...(o.done !== undefined ? { action: 'stage' as const, note: o.done ? 'done' : 'open' } : {}) });
  }

  /**
   * Changes what the person or the loop writes. `fields` is merged; the caller (the service) has
   * already checked the transition and the permission. One event is added when `action` is given,
   * with `eventActor` when the change was proposed by a session and the person accepted it.
   */
  async update(id: string, fields: Record<string, string | number | boolean | null>, o: {
    actor: Actor; action?: TaskEventAction; note?: string | null; placed?: boolean; eventActor?: Actor;
  }): Promise<TaskView> {
    await this.open();
    const row = await this.row(id, o.actor);
    if (!row) throw new TaskError('not-found');
    const data: Record<string, string | number | boolean | null> = { ...fields };
    if (o.action && !['created', 'stage', 'edited'].includes(o.action)) data.history = true;
    if (o.placed) data.placedAt = this.now();
    const at = this.now();
    // Stage and its derived flag always travel together, so a page from before stages reads the same.
    if (data.stage !== undefined) data.done = data.stage === 'done';
    if (data.stage === 'done' && data.doneAt === undefined) data.doneAt = at;
    const change = o.action === 'edited' ? editChangeOf(row.data, data) : null;
    const event = o.action ? this.eventOp(id, o.action, o.note ?? null, o.eventActor ?? o.actor, at, false, change) : null;
    const trim = event ? await this.trimOp(id) : null;
    try {
      await this.store.batch(this.ctx(o.actor), [
        { op: 'update', space: TASKS_SPACE, id, data },
        ...(event && trim ? [event, trim] : []),
      ]);
    } catch (e) {
      if (e instanceof DataStoreError && e.code === 'not-found') throw new TaskError('not-found');
      throw e;
    }
    // Taken away between the read and this write (another tab): it is not there, never a ghost.
    if (!(await this.row(id, o.actor))) throw new TaskError('not-found');
    return this.enriched({ ...row, updatedAt: at, data: { ...row.data, ...data } }, o.actor);
  }

  /**
   * A main task and its subtasks change in one batch: the parent's fields and event, and each
   * subtask's new project and its `edited` event. Either all of them are applied or none is.
   */
  async updateWithSlices(
    parentId: string,
    parentData: Record<string, string | number | boolean | null>,
    parentEvent: { action: TaskEventAction; note: string | null } | null,
    sliceIds: readonly string[],
    project: string | null,
    actor: Actor,
    at: number,
    placed: boolean,
  ): Promise<TaskView> {
    await this.open();
    const row = await this.row(parentId, actor);
    if (!row) throw new TaskError('not-found');
    const data = { ...parentData };
    if (parentEvent && !['created', 'stage', 'edited'].includes(parentEvent.action)) data.history = true;
    if (placed) data.placedAt = at;
    if (data.stage !== undefined) data.done = data.stage === 'done';
    if (data.stage === 'done' && data.doneAt === undefined) data.doneAt = at;
    const ops: StoreOp[] = [{ op: 'update', space: TASKS_SPACE, id: parentId, data }];
    if (parentEvent) {
      const change = parentEvent.action === 'edited' ? editChangeOf(row.data, data) : null;
      ops.push(this.eventOp(parentId, parentEvent.action, parentEvent.note, actor, at, false, change));
      ops.push(await this.trimOp(parentId));
    }
    for (const sliceId of sliceIds) {
      ops.push({ op: 'update', space: TASKS_SPACE, id: sliceId, data: { project } });
      ops.push(this.eventOp(sliceId, 'edited', 'project', actor, at));
      ops.push(await this.trimOp(sliceId));
    }
    try {
      await this.store.batch(this.ctx(actor), ops);
    } catch (e) {
      if (e instanceof DataStoreError && e.code === 'not-found') throw new TaskError('not-found');
      throw e;
    }
    const updated = await this.row(parentId, actor);
    if (!updated) throw new TaskError('not-found');
    return this.enriched(updated, actor);
  }

  /** Records one action in the task's history, without touching the task. */
  async note(id: string, action: TaskEventAction, actor: Actor, note: string | null = null): Promise<void> {
    await this.open();
    const blocking = action !== 'created' && action !== 'stage' && action !== 'edited';
    const trim = await this.trimOp(id);
    await this.store.batch(this.ctx(actor), [
      ...(blocking ? [{ op: 'update' as const, space: TASKS_SPACE, id, data: { history: true } }] : []),
      { op: 'insert', space: TASKS_EVENTS_SPACE, records: [this.eventRecord(id, action, note, actor, this.now())] },
      trim,
    ]);
  }

  /** Takes it away for good (Deshacer on the page writes it again). It and its history go in one batch. */
  async remove(id: string, actor: Actor = personActor(this.person)): Promise<void> {
    await this.open();
    // Every row, paged: an old task may keep more than the history's own cap. All in the same batch as the row.
    const ids: string[] = [];
    for (;;) {
      const page = await this.store.find(this.ctx(actor), TASKS_EVENTS_SPACE, {
        where: [{ field: 'taskId', op: 'eq', value: id }], order: [{ field: 'id' }], limit: 1_000, offset: ids.length,
      });
      ids.push(...page.map((r) => r.id));
      if (page.length < 1_000) break;
    }
    const deletes = [];
    for (let base = 0; base < ids.length; base += 400) deletes.push({ op: 'delete' as const, space: TASKS_EVENTS_SPACE, ids: ids.slice(base, base + 400) });
    const res = await this.store.batch(this.ctx(actor), [
      ...deletes,
      { op: 'delete', space: TASKS_SPACE, ids: [id] },
    ]);
    const last = res[res.length - 1];
    const deleted = last && 'deleted' in last ? last.deleted : 0;
    if (!deleted) throw new TaskError('not-found');
  }

  /** The cap of a task's history, as one op of the same batch that inserts the new event. */
  /**
   * The trim that keeps the history at its cap, never dropping the last start (`started`, `taken`
   * or `changes`): the start is excluded from the trim and the rest keep the cap's room.
   */
  private async trimOp(id: string) {
    const start = await this.lastStart(id, personActor(this.person));
    const where: { field: string; op: 'eq' | 'ne'; value: string }[] = [{ field: 'taskId', op: 'eq', value: id }];
    if (start) where.push({ field: 'id', op: 'ne', value: start.id });
    return {
      op: 'trim' as const, space: TASKS_EVENTS_SPACE,
      trim: {
        where,
        keep: start ? TASK_EVENTS_MAX - 1 : TASK_EVENTS_MAX,
        order: [{ field: 'at', desc: true }, { field: 'id', desc: true }],
      },
    };
  }

  private eventOp(id: string, action: TaskEventAction, note: string | null, actor: Actor, at: number, bySession = false, change: string | null = null) {
    return { op: 'insert' as const, space: TASKS_EVENTS_SPACE, records: [this.eventRecord(id, action, note, actor, at, bySession, change)] };
  }

  private eventRecord(id: string, action: TaskEventAction, note: string | null, actor: Actor, at: number, bySession = false, change: string | null = null) {
    return {
      id: this.newId(),
      scope: { kind: 'all' as const },
      data: {
        taskId: id, action, at,
        note: note ? taskEventNote(note) : null,
        actorKind: actor.kind, actorId: actor.id,
        actorFor: actor.for ?? null,
        bySession, change,
      } as Record<string, string | number | boolean | null>,
    };
  }

  private async row(id: string, actor: Actor): Promise<StoreRecord | null> {
    return (await this.store.find(this.ctx(actor), TASKS_SPACE, { where: [{ field: 'id', op: 'eq', value: id }], limit: 1 }))[0] ?? null;
  }

  /**
   * Refuses one more open task past TASKS_OPEN_MAX, so the list (read up to that many) never hides
   * any. Two tabs at once may pass it by one: the count and the write are two steps.
   */
  private async roomForOne(actor: Actor): Promise<void> {
    const [all, discarded] = await Promise.all([
      this.store.count(this.ctx(actor), TASKS_SPACE, { where: [{ field: 'done', op: 'eq', value: false }] }),
      this.store.count(this.ctx(actor), TASKS_SPACE, { where: [{ field: 'done', op: 'eq', value: false }, { field: 'stage', op: 'eq', value: 'discarded' }] }),
    ]);
    if (all - discarded >= TASKS_OPEN_MAX) throw new TaskError('too-many');
  }
}

const records = (r: unknown): StoreRecord[] => (r && typeof r === 'object' && 'records' in r ? (r as { records: StoreRecord[] }).records : []);

const deliveryOf = (raw: unknown): TaskDeliveryView | null => {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const p = JSON.parse(raw) as { summary?: unknown; at?: unknown; files?: unknown };
    if (typeof p.summary !== 'string' || typeof p.at !== 'number' || !Array.isArray(p.files)) return null;
    return {
      summary: p.summary, at: p.at,
      files: p.files.flatMap((f) => {
        const x = f as { id?: unknown; sessionId?: unknown; path?: unknown; name?: unknown; caption?: unknown };
        return typeof x.path === 'string' ? [{
          id: typeof x.id === 'string' && x.id ? x.id : null,
          sessionId: typeof x.sessionId === 'string' && x.sessionId ? x.sessionId : null,
          path: x.path, name: typeof x.name === 'string' ? x.name : null, caption: typeof x.caption === 'string' ? x.caption : null,
        }] : [];
      }),
    };
  } catch { return null; }
};

const withStats = (task: TaskView, stats: { total: number; done: number; all: number } | undefined): TaskView => ({
  ...task,
  sliceCount: stats?.total ?? 0,
  slicesDone: stats?.done ?? 0,
  isParent: (stats?.all ?? 0) > 0,
});

function viewOf(r: StoreRecord): TaskView {
  const d = r.data;
  const stage = stageOf(d);
  return {
    id: r.id,
    text: String(d.text ?? ''),
    group: isGroup(d.group) ? d.group : 'unsorted',
    stage,
    done: stage === 'done',
    doneAt: typeof d.doneAt === 'number' ? d.doneAt : null,
    placedAt: typeof d.placedAt === 'number' ? d.placedAt : r.createdAt,
    createdAt: r.createdAt,
    project: typeof d.project === 'string' && d.project ? d.project : null,
    assistant: typeof d.assistant === 'string' && d.assistant ? d.assistant : null,
    model: typeof d.model === 'string' && d.model ? d.model : null,
    brief: typeof d.brief === 'string' && d.brief ? d.brief : null,
    criteria: typeof d.criteria === 'string' && d.criteria ? d.criteria : null,
    sessionId: typeof d.sessionId === 'string' && d.sessionId ? d.sessionId : null,
    originSessionId: typeof d.originSessionId === 'string' && d.originSessionId ? d.originSessionId : null,
    parentId: typeof d.parentId === 'string' && d.parentId ? d.parentId : null,
    sliceCount: 0,
    slicesDone: 0,
    isParent: false,
    delivery: deliveryOf(d.delivery),
    startError: typeof d.startError === 'string' && d.startError ? d.startError : null,
    session: null,
    sessionMissing: false,
    hasHistory: d.history === true,
  };
}

function eventOf(r: StoreRecord): TaskEventView {
  const d = r.data;
  const action = typeof d.action === 'string' && (TASK_EVENT_ACTIONS as readonly string[]).includes(d.action)
    ? d.action as TaskEventAction : 'stage';
  return {
    id: r.id,
    action,
    at: typeof d.at === 'number' ? d.at : r.createdAt,
    note: typeof d.note === 'string' && d.note ? d.note : null,
    actor: {
      kind: typeof d.actorKind === 'string' ? d.actorKind : 'person',
      id: typeof d.actorId === 'string' ? d.actorId : '',
      ...(typeof d.actorFor === 'string' && d.actorFor ? { for: d.actorFor } : {}),
    },
    ...(d.bySession === true ? { bySession: true as const } : {}),
    ...(d.action === 'edited' ? editChangeMarks(d.change) : {}),
  };
}
