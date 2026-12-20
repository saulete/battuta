import { z } from 'zod';
import { sendEmpty, sendJson, type Ctx, type Route } from '../http.ts';
import { TaskError, TaskBeforeSchema, TaskProposalStoreError, type TaskService, type TaskProposals } from '../../core/tasks/index.ts';
import { TASK_GROUPS, TASK_SUMMARY_MAX, TASKS_TABLE_STAGES, type TaskProposalField } from '../../shared/tasks.ts';
import { taskExportFileName, taskExportMarkdown } from '../../shared/task-export.ts';
import { notesHeader } from '../../shared/export-formats.ts';
import { makeT, type Lang } from '../../shared/i18n/t.ts';
import { ExportError } from '../../system/export/convert.ts';
import type { Exporter } from '../../system/export/exporter.ts';

/** Loose here: the store trims and says `too-long` past TASK_TEXT_MAX once the text is one line. */
const Text = z.string().max(2_000);
const Block = z.string().max(40_000);
const AddSchema = z.object({
  text: Text, group: z.enum(TASK_GROUPS).optional(), done: z.boolean().optional(),
  project: Block.nullable().optional(), brief: Block.nullable().optional(),
  criteria: Block.nullable().optional(), assistant: z.string().max(40).nullable().optional(), model: z.string().max(300).nullable().optional(),
  /** A stage is never written: it moves with an action. Declared only to answer `stage-not-writable`. */
  stage: z.unknown().optional(),
});
const ChangeSchema = z.object({
  text: Text.optional(),
  group: z.enum(TASK_GROUPS).optional(), done: z.boolean().optional(),
  project: Block.nullable().optional(), brief: Block.nullable().optional(), criteria: Block.nullable().optional(),
  assistant: z.string().max(40).nullable().optional(), model: z.string().max(300).nullable().optional(),
  /** What the editor read of each field it changes: one that moved meanwhile is 409 `stale`. */
  before: TaskBeforeSchema.optional(),
  /** A stage is never written: it moves with an action. Declared only to answer `stage-not-writable`. */
  stage: z.unknown().optional(),
}).refine((b) => Object.entries(b).some(([k, v]) => k !== 'before' && v !== undefined), { message: 'nothing to change' });
/** A slice inherits the feature's project: it is never chosen here. */
const SliceSchema = z.object({
  text: Text, group: z.enum(TASK_GROUPS).optional(),
  brief: Block.nullable().optional(), criteria: Block.nullable().optional(),
  assistant: z.string().max(40).nullable().optional(), model: z.string().max(300).nullable().optional(),
  stage: z.unknown().optional(),
});
const StartSchema = z.object({
  project: z.string().min(1).max(4_096),
  assistant: z.enum(['claude-code', 'opencode']).nullable().optional(),
  model: z.string().max(300).nullable().optional(),
  /** Two clicks, two tabs: the same key answers the same start, never a second session. */
  key: z.string().min(1).max(100).optional(),
});
const DeliverSchema = z.object({ summary: z.string().max(TASK_SUMMARY_MAX).optional() });
const ChangesSchema = z.object({ note: z.string().min(1).max(TASK_SUMMARY_MAX) });
const FromSessionSchema = z.object({
  sessionId: z.string().min(1).max(200),
  text: z.string().max(2_000),
  brief: Block.nullable().optional(),
  criteria: Block.nullable().optional(),
  stage: z.unknown().optional(),
});
const ProposalEditSchema = z.object({
  text: z.string().max(2_000).optional(),
  brief: Block.nullable().optional(),
  criteria: Block.nullable().optional(),
  project: Block.nullable().optional(),
  group: z.enum(TASK_GROUPS).optional(),
  stage: z.unknown().optional(),
});
const Empty = z.object({}).passthrough();
/** The search of the done and discarded tasks the list did not load, with the table's filters. */
const OldSearchQuery = z.object({
  q: z.string().max(2_000).optional(),
  stage: z.enum(TASKS_TABLE_STAGES).optional(),
  project: z.string().max(4_096).optional(),
  when: z.enum(['all', ...TASK_GROUPS]).optional(),
});
/** «Exportar a Word» (spec 6): the task as a Word document, in the page's language. */
const ExportQuery = z.object({ to: z.enum(['docx']), lang: z.enum(['es', 'en']).optional() });
/** Why «Exportar a Word» was refused, as an HTTP status (the same as the other conversions). */
const EXPORT_STATUS: Record<string, number> = {
  unsupported: 415, 'not-text': 415, 'too-big': 413, 'too-many-blocks': 413, busy: 503, timeout: 503, failed: 500,
};
const EXPORT_HEADERS = (name: string) => ({
  'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
  'x-content-type-options': 'nosniff', 'cache-control': 'no-store',
});

const STATUS = {
  empty: 400, 'too-long': 400, 'not-found': 404, 'session-not-found': 404, 'too-many': 409, 'has-history': 409,
  'project-required': 400, 'not-startable': 409, 'start-failed': 409, 'not-in-review': 409,
  forbidden: 403, 'no-delivery': 400, 'note-required': 400,
  'has-children': 409, 'too-deep': 400, 'too-many-children': 409, 'too-many-running': 409,
  'open-children': 409, 'not-container': 409, 'project-inherited': 400,
  stale: 409, 'invalid-field': 400, 'team-off': 409, 'restore-expired': 410, cancelled: 409,
} as const;

export interface TaskRouteDeps {
  /** This person's tasks; null when there is no data store (a layer of several people that brings none). */
  tasks: () => TaskService | null;
  /** What a session proposed and the person has not answered yet. */
  proposals: () => TaskProposals;
  /** After a change, so the person's other tabs and devices read again. */
  changed: () => void;
  /** The existing Word/Excel converter, for «Exportar a Word»; without it that export answers 404. */
  exporter?: () => Exporter | null;
}

/** A loose `stage` is refused with its own code; the other unknown fields keep behaving as before. */
function stageSent(c: Ctx, b: { stage?: unknown }): boolean {
  if (!Object.prototype.hasOwnProperty.call(b, 'stage')) return false;
  sendJson(c.res, 400, { error: 'stage-not-writable' });
  return true;
}

/** Tareas (spec 6): the list, a new task, its panel, Empezar, and the loop of review. */
export function taskRoutes(d: TaskRouteDeps): Route[] {
  const run = async (c: Ctx, fn: (t: TaskService) => Promise<void>): Promise<void> => {
    const t = d.tasks();
    if (!t) { sendJson(c.res, 503, { error: 'store-unavailable' }); return; }
    try { await fn(t); } catch (e) {
      if (e instanceof TaskError) {
        if (!c.res.destroyed) sendJson(c.res, STATUS[e.code] ?? 400, { error: e.code, ...(e.detail ? { detail: e.detail } : {}) });
        return;
      }
      throw e;
    }
  };
  return [
    {
      method: 'GET', path: '/api/tasks', access: 'session',
      handler: (c) => run(c, async (t) => sendJson(c.res, 200, await t.list())),
    },
    {
      method: 'POST', path: '/api/tasks', access: 'session',
      handler: (c) => run(c, async (t) => {
        const b = await c.body(AddSchema);
        if (stageSent(c, b)) return;
        const task = await t.add(b.text, {
          ...(b.group ? { group: b.group } : {}), ...(b.done !== undefined ? { done: b.done } : {}),
          ...(b.project !== undefined ? { project: b.project } : {}),
          ...(b.brief !== undefined ? { brief: b.brief } : {}), ...(b.criteria !== undefined ? { criteria: b.criteria } : {}),
          ...(b.assistant !== undefined ? { assistant: b.assistant } : {}), ...(b.model !== undefined ? { model: b.model } : {}),
        });
        d.changed();
        sendJson(c.res, 200, task);
      }),
    },
    {
      method: 'POST', path: '/api/tasks/from-session', access: 'session',
      handler: (c) => run(c, async (t) => {
        const b = await c.body(FromSessionSchema);
        if (stageSent(c, b)) return;
        const task = await t.addFromSession({
          sessionId: b.sessionId, text: b.text,
          ...(b.brief !== undefined ? { brief: b.brief } : {}),
          ...(b.criteria !== undefined ? { criteria: b.criteria } : {}),
        });
        d.changed();
        sendJson(c.res, 200, task);
      }),
    },
    {
      method: 'GET', path: '/api/tasks/proposals', access: 'session',
      handler: (c) => run(c, async () => sendJson(c.res, 200, d.proposals().list())),
    },
    {
      method: 'POST', path: '/api/tasks/proposals/:pid/accept', access: 'session',
      handler: (c) => run(c, async (t) => {
        const b = await c.body(ProposalEditSchema);
        if (stageSent(c, b)) return;
        try {
          const { result } = await d.proposals().accept(c.params.pid!, async (p) => {
            if (p.mode === 'create') {
              const text = b.text ?? p.draft.text;
              const brief = b.brief !== undefined ? b.brief : p.draft.brief;
              const criteria = b.criteria !== undefined ? b.criteria : p.draft.criteria;
              if (p.parentId) {
                return (await t.addSlice(p.parentId, text, {
                  brief, criteria, assistant: p.assistant, originSessionId: p.sessionId, textBySession: true,
                })).slice;
              }
              const withProject = (project: string | null) => t.add(text, {
                project, assistant: p.assistant, originSessionId: p.sessionId, brief, criteria, textBySession: true,
              });
              // The person may choose a project in the card: that choice is checked. Without one,
              // a session's folder that is not a project is not a reason to refuse the task.
              if (b.project !== undefined) return withProject(b.project);
              try {
                return await withProject(p.projectPath);
              } catch (e) {
                if (e instanceof TaskError && e.code === 'forbidden'
                  && (e.detail === 'project-not-allowed' || e.detail === 'project-system')) return withProject(null);
                throw e;
              }
            }
            if (p.mode === 'update') {
              const values: Partial<Record<TaskProposalField, string | null>> = {};
              for (const change of p.changes) {
                if (change.field === 'group') {
                  if (b.group !== undefined) values.group = b.group;
                } else if (b[change.field] !== undefined) {
                  values[change.field] = b[change.field]!;
                }
              }
              return t.proposals.applyProposal(p.taskId, {
                changes: p.changes, values, sessionId: p.sessionId, projectPath: p.projectPath,
              });
            }
            return t.proposals.acceptRemovalProposal(p.taskId, {
              removal: p.removal, snapshot: p.snapshot, sessionId: p.sessionId, projectPath: p.projectPath,
            });
          });
          d.changed();
          sendJson(c.res, 200, result);
        } catch (e) {
          if (e instanceof TaskProposalStoreError) { sendJson(c.res, 500, { error: 'store-failed' }); return; }
          throw e;
        }
      }),
    },
    {
      method: 'POST', path: '/api/tasks/proposals/:pid/discard', access: 'session',
      handler: (c) => run(c, async () => {
        await c.body(Empty);
        try { d.proposals().discard(c.params.pid!); } catch { sendJson(c.res, 404, { error: 'not-found' }); return; }
        d.changed();
        sendEmpty(c.res, 204);
      }),
    },
    {
      method: 'GET', path: '/api/tasks/search', access: 'session',
      handler: (c) => run(c, async (t) => {
        const parsed = OldSearchQuery.safeParse(Object.fromEntries(c.url.searchParams));
        if (!parsed.success) { sendJson(c.res, 400, { error: 'invalid' }); return; }
        const b = parsed.data;
        const gone = new AbortController();
        const close = (): void => { if (!c.res.writableFinished) gone.abort(); };
        c.res.once('close', close);
        try {
          const found = await t.searchOlder(b.q ?? '', {
            ...(b.stage ? { stage: b.stage } : {}),
            ...(b.project !== undefined ? { project: b.project } : {}),
            ...(b.when ? { when: b.when } : {}),
          }, undefined, gone.signal);
          if (!c.res.destroyed) sendJson(c.res, 200, found);
        } finally {
          c.res.off('close', close);
        }
      }),
    },
    {
      method: 'GET', path: '/api/tasks/:id/export', access: 'session',
      handler: (c) => run(c, async (t) => {
        const parsed = ExportQuery.safeParse(Object.fromEntries(c.url.searchParams));
        if (!parsed.success) { sendJson(c.res, 400, { error: 'invalid' }); return; }
        const exp = d.exporter?.();
        if (!exp) { sendJson(c.res, 404, { error: 'not-found' }); return; }
        const detail = await t.detail(c.params.id!, undefined, { reconcile: false });
        const lang: Lang = parsed.data.lang ?? 'es';
        const now = new Date();
        const mdName = taskExportFileName(detail.task.text, 'md', now);
        const bytes = new TextEncoder().encode(taskExportMarkdown(detail, makeT(lang)));
        try {
          const out = await exp.exportBytes(mdName, bytes, 'docx');
          const body = Buffer.from(out.data.buffer, out.data.byteOffset, out.data.byteLength);
          c.res.writeHead(200, {
            ...EXPORT_HEADERS(out.name),
            'content-length': String(body.byteLength),
            'x-battuta-export-notes': notesHeader(out.notes),
          });
          c.res.end(body);
        } catch (e) {
          if (e instanceof ExportError) { sendJson(c.res, EXPORT_STATUS[e.message] ?? 500, { error: e.message }); return; }
          throw e;
        }
      }),
    },
    {
      method: 'GET', path: '/api/tasks/:id', access: 'session',
      handler: (c) => run(c, async (t) => sendJson(c.res, 200, await t.detail(c.params.id!))),
    },
    {
      method: 'POST', path: '/api/tasks/:id/slices', access: 'session',
      handler: (c) => run(c, async (t) => {
        const b = await c.body(SliceSchema);
        if (stageSent(c, b)) return;
        const added = await t.addSlice(c.params.id!, b.text, {
          ...(b.group ? { group: b.group } : {}),
          ...(b.brief !== undefined ? { brief: b.brief } : {}), ...(b.criteria !== undefined ? { criteria: b.criteria } : {}),
          ...(b.assistant !== undefined ? { assistant: b.assistant } : {}), ...(b.model !== undefined ? { model: b.model } : {}),
        });
        d.changed();
        sendJson(c.res, 200, added);
      }),
    },
    {
      method: 'POST', path: '/api/tasks/:id', access: 'session',
      handler: (c) => run(c, async (t) => {
        const b = await c.body(ChangeSchema);
        if (stageSent(c, b)) return;
        const task = await t.change(c.params.id!, {
          ...(b.text !== undefined ? { text: b.text } : {}),
          ...(b.group ? { group: b.group } : {}), ...(b.done !== undefined ? { done: b.done } : {}),
          ...(b.project !== undefined ? { project: b.project } : {}),
          ...(b.brief !== undefined ? { brief: b.brief } : {}), ...(b.criteria !== undefined ? { criteria: b.criteria } : {}),
          ...(b.assistant !== undefined ? { assistant: b.assistant } : {}), ...(b.model !== undefined ? { model: b.model } : {}),
          ...(b.before ? { before: b.before } : {}),
        });
        d.changed();
        sendJson(c.res, 200, task);
      }),
    },
    {
      method: 'POST', path: '/api/tasks/:id/start', access: 'session',
      handler: (c) => run(c, async (t) => {
        const b = await c.body(StartSchema);
        const task = await t.start(c.params.id!, {
          project: b.project, ...(b.assistant !== undefined ? { assistant: b.assistant } : {}),
          ...(b.model !== undefined ? { model: b.model } : {}), ...(b.key ? { key: b.key } : {}),
        });
        d.changed();
        sendJson(c.res, 200, task);
      }),
    },
    {
      method: 'POST', path: '/api/tasks/:id/deliver', access: 'session',
      handler: (c) => run(c, async (t) => {
        const b = await c.body(DeliverSchema);
        const task = await t.deliver(c.params.id!, { ...(b.summary !== undefined ? { summary: b.summary } : {}) });
        d.changed();
        sendJson(c.res, 200, task);
      }),
    },
    {
      method: 'POST', path: '/api/tasks/:id/coordinate', access: 'session',
      handler: (c) => run(c, async (t) => {
        await c.body(Empty);
        const out = await t.coordinate(c.params.id!);
        d.changed();
        sendJson(c.res, 200, out);
      }),
    },
    {
      method: 'POST', path: '/api/tasks/:id/merge', access: 'session',
      handler: (c) => run(c, async (t) => {
        await c.body(Empty);
        const out = await t.merge(c.params.id!);
        d.changed();
        sendJson(c.res, out.status, out.body);
      }),
    },
    {
      method: 'POST', path: '/api/tasks/:id/accept', access: 'session',
      handler: (c) => run(c, async (t) => {
        await c.body(Empty);
        const task = await t.accept(c.params.id!);
        d.changed();
        sendJson(c.res, 200, task);
      }),
    },
    {
      method: 'POST', path: '/api/tasks/:id/continue', access: 'session',
      handler: (c) => run(c, async (t) => {
        await c.body(Empty);
        const task = await t.continueTask(c.params.id!);
        d.changed();
        sendJson(c.res, 200, task);
      }),
    },
    {
      method: 'POST', path: '/api/tasks/:id/changes', access: 'session',
      handler: (c) => run(c, async (t) => {
        const b = await c.body(ChangesSchema);
        const task = await t.requestChanges(c.params.id!, b.note);
        d.changed();
        sendJson(c.res, 200, task);
      }),
    },
    {
      method: 'POST', path: '/api/tasks/:id/discard', access: 'session',
      handler: (c) => run(c, async (t) => {
        await c.body(Empty);
        const task = await t.discard(c.params.id!);
        d.changed();
        sendJson(c.res, 200, task);
      }),
    },
    {
      method: 'POST', path: '/api/tasks/:id/reopen', access: 'session',
      handler: (c) => run(c, async (t) => {
        await c.body(Empty);
        const task = await t.reopen(c.params.id!);
        d.changed();
        sendJson(c.res, 200, task);
      }),
    },
    {
      method: 'POST', path: '/api/tasks/:id/restore', access: 'session',
      handler: (c) => run(c, async (t) => {
        await c.body(Empty);
        const task = await t.restore(c.params.id!);
        d.changed();
        sendJson(c.res, 200, task);
      }),
    },
    {
      method: 'POST', path: '/api/tasks/:id/remove', access: 'session',
      handler: (c) => run(c, async (t) => {
        await c.body(Empty);
        await t.remove(c.params.id!);
        d.changed();
        sendEmpty(c.res, 204);
      }),
    },
  ];
}
