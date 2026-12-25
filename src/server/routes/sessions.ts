import { z } from 'zod';
import { join } from 'node:path';
import { HttpError, sendEmpty, sendJson, type Route, type Ctx } from '../http.ts';
import { SessionError, type SessionManager } from '../../core/sessions.ts';
import { InactiveArchive, ArchiveJournalFile } from '../../core/session-archive/index.ts';
import type { WorktreeView } from '../../core/worktrees.ts';
import { sessionArchiveRoutes } from './session-archive.ts';
import { AutomationMessageForm } from '../../core/builders.ts';
import { ASSISTANTS } from '../../shared/assistants.ts';
import { LEVELS } from '../../shared/levels.ts';
import { nameFrom } from '../../shared/session-name.ts';
import { chatTail, tailIds } from '../../shared/chat-tail.ts';
import type { ChatItem } from '../../shared/chat.ts';

/** At most this many tiles get their lines in one request (issue 189); the rest show what they do now. */
const MAX_SESSION_TAILS = 40;

const Mode = z.enum(['default', 'acceptEdits', 'plan', 'bypassPermissions', 'auto']);
/** What a session made from «✦ Nueva …» is going to create (4B): its phrase goes first and its draft exists before the turn. */
/** `flow`: «Nuevo flujo», a session that writes a flow with its drawing beside the chat; it has no draft of the «Automatizar» tab.
 * `any`: the box of Automatizar, where the assistant chooses between a routine, a flow and a recipe; no draft either. */
const Automate = z.enum(['routine', 'recipe', 'skill', 'flow', 'any']);
export type SessionAutomate = z.infer<typeof Automate>;
const CreateSchema = z.object({
  cwd: z.string().min(1).max(4096),
  text: z.string().min(1).max(200_000),
  permissionMode: Mode,
  /** Claude Code unless said; another only where it is on. */
  assistant: z.enum(ASSISTANTS).optional(),
  /** The level it starts with (spec 6, phase 2): its variant decides the model, effort and reserves. */
  level: z.enum(LEVELS).optional(),
  /** `<provider>/<model>` (spec 6); OpenRouter ids carry their own slash. */
  model: z.string().max(300).optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional(),
  ultracode: z.boolean().optional(),
  /** A new worktree with this name (spec 6): letters, digits and dashes. */
  worktree: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/).optional(),
  /** «Responde a» (spec 6): a session of Battuta that gets this one's answers. */
  parentId: z.string().regex(/^[A-Za-z0-9-]{1,80}$/).optional(),
  /** The name to start with, when the text carries more than the words (attached files' paths). */
  name: z.string().min(1).max(200).optional(),
  /** The files uploaded for this launch (POST /api/attachments): what the session may read with read_document. */
  attachments: z.array(z.string().min(1).max(4096)).max(10).optional(),
  /** «No: abrir sin sus ajustes»: the folder's settings are not trusted; remembered for this content. */
  folderTrust: z.literal('without').optional(),
  /** «✦ Nueva receta / rutina / skill» (4B): the first message says what it will create. */
  automate: Automate.optional(),
  /** The recipe a `/battuta:` line launches: the session keeps it for its page's deliveries. */
  recipe: z.object({ name: z.string().min(1).max(200), layer: z.string().min(1).max(4200) }).optional(),
});
const MessageSchema = z.object({
  text: z.string().min(1).max(200_000),
  mode: z.enum(['now', 'after']),
  /** The «Automatizar» tab sends the draft's form with the message, as data with a nonce. */
  automation: z.object({ form: AutomationMessageForm }).strict().optional(),
});
const ModelSchema = z.object({ model: z.string().min(1).max(300) });
const EffortSchema = z.object({ effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable(), ultracode: z.boolean() });
const ModeSchema = z.object({ mode: Mode });
const Empty = z.object({}).passthrough();
/** «Borrar»; `close`: an open one is closed first, in the same operation (else 409 `still-open`). */
const RemoveSchema = z.object({ close: z.literal(true).optional() }).passthrough();
const Note = z.string().max(20_000).optional();
/** Only decisions and answers to questions: a tool input never comes from the page (spec 4). */
const AnswerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('permission'), decision: z.enum(['allow', 'deny', 'always', 'always-any', 'accept-edits']), message: Note }),
  z.object({ kind: z.literal('question'), answers: z.record(z.string().max(20_000), z.array(z.string().max(5000)).max(20)), other: z.record(z.string().max(20_000), z.string().max(20_000)).optional() }),
  z.object({ kind: z.literal('plan'), decision: z.enum(['build', 'build-accept', 'revise']), message: Note }),
]);

const STATUS: Record<string, number> = { 'not-found': 404, 'not-a-repo': 400, closed: 409, 'bad-folder': 400, forbidden: 400, 'empty-message': 400, 'pending-first': 409, 'no-rule': 400, orphan: 409, 'still-open': 409, 'still-running': 409, stopping: 503, 'also-outside': 409, released: 409, 'empty-name': 400, 'not-orphan': 409, 'routine-run': 409, cycle: 409, 'trash-unsaved': 507, unknown: 409, 'assistant-unavailable': 409, 'model-unavailable': 409, 'not-for-assistant': 400, 'worktrees-off': 409, 'repo-untrusted': 409, 'worktree-failed': 409, 'worktree-no-folder': 409, 'branch-taken': 409, 'worktree-name-taken': 409, 'worktree-no-permission': 409, 'nothing-to-retry': 409, overtaken: 409, 'limits-model': 409, 'limits-assistant': 409, 'app-unknown': 409 };
const RenameSchema = z.object({ name: z.string().min(1).max(200) });
/** «Responde a» after the launch (spec 6): the coordinator session, or none. */
const ParentSchema = z.object({ parentId: z.string().regex(/^[A-Za-z0-9-]{1,80}$/).nullable() });
const SeenRestoreSchema = z.object({ before: z.number().nullable(), unanswered: z.number().nullable().optional() });
const SeenSchema = z.object({ left: z.boolean().optional() });
const UnansweredSchema = z.object({ entries: z.record(z.string().max(100), z.number()).refine((x) => Object.keys(x).length <= 5000) });
const ResendSchema = z.object({ send: z.boolean() });

/** Runs a handler and turns session errors into HTTP errors with a stable code. */
const guard = (fn: (c: Ctx) => Promise<void>) => async (c: Ctx) => {
  try {
    await fn(c);
  } catch (e) {
    if (e instanceof SessionError) throw new HttpError(STATUS[e.code] ?? 400, e.code, e.extra);
    throw e;
  }
};

/**
 * The user took part (spec 6, the coordinator's cap): wrote from the box, or answered a question.
 * Here, at the box's door, so neither Battuta's own messages nor a permission's yes or no count.
 */
export interface UserTookPart { wrote?: (id: string, text: string) => void; answered?: (id: string) => void; /** «Enviar ahora» on a queued message. */ sentQueued?: (id: string) => void }

/**
 * How a session made for an automation is told and gets its draft (4B): the phrase per kind goes
 * before the person's words, and the draft exists before the first turn, so a proposal lands in it.
 */
export interface NewAutomation {
  prompt: (kind: SessionAutomate, what: string, req: import('node:http').IncomingMessage) => string;
  /** Before its first turn, with its folder ready; what it returns is kept in its record. */
  start: (id: string, kind: SessionAutomate) => Promise<void | { flowsAtStart?: Record<string, number>; flowDraft?: { name?: string } }>;
  /** Whether that kind's module is on: without it, no session is made (409 `module_disabled`). */
  on?: (kind: SessionAutomate) => boolean;
}

/**
 * `checkMode`: refuses a permission mode the settings do not allow («Saltarse los permisos» off),
 * before a session starts with it or changes to it.
 */
/**
 * `uploads`: the launch's uploaded files, each checked to be one Battuta saved in the uploads folder
 * (a refusal throws `bad-attachment`). Without it, no attachment is recorded.
 */
export function sessionRoutes(sessions: SessionManager, lastSeq: () => number, onRuleSaved: () => void = () => {}, took: UserTookPart = {}, checkMode: (mode: string) => void, uploads?: (paths: string[]) => Promise<{ path: string; folder: boolean }[]>, trustGate?: (cwd: string, assistant: string | undefined, choice?: 'without') => Promise<void>, onAnswer?: (id: string, a: { kind: string; decision?: string }) => void, onAutomationMessage?: (id: string, text: string, mode: 'now' | 'after', form: import('../../core/builders.ts').AutomationMessageForm) => Promise<void>, onPersonClosed?: (id: string) => boolean | void | Promise<boolean | void>, newAutomation?: NewAutomation, home?: string, worktrees?: (projectPath: string) => Promise<WorktreeView[]>): Route[] {
  const id = (c: Ctx) => c.params.id!;
  // A batch of inactive sessions is resumed before the page lists them again: a restart in the
  // middle of one never leaves a session half archived (issue 282).
  const archive = home ? new InactiveArchive({
    sessions: () => sessions.list(),
    archive: (x) => sessions.archive(x),
    unarchive: (x) => sessions.unarchive(x),
    ...(worktrees ? { worktrees } : {}),
    journal: new ArchiveJournalFile(join(home, 'session-archive.json')),
  }) : null;
  if (archive) void archive.resume().catch((e: unknown) => console.error('inactive archive: resume:', e));
  return [
    ...(archive ? sessionArchiveRoutes(archive) : []),
    { method: 'GET', path: '/api/sessions', access: 'session', handler: ({ res }) => sendJson(res, 200, sessions.list()) },
    {
      method: 'POST', path: '/api/sessions', access: 'session',
      handler: guard(async ({ req, res, body }) => {
        const { attachments, folderTrust, automate, ...b } = await body(CreateSchema);
        checkMode(b.permissionMode);
        if (automate && !newAutomation) throw new HttpError(400, 'invalid');
        // Its module off: no session and no turn for a draft that would never exist.
        if (automate && newAutomation!.on && !newAutomation!.on(automate)) throw new HttpError(409, 'module_disabled');
        // A folder whose settings run something and are not trusted: the page asks first.
        await trustGate?.(b.cwd, b.assistant, folderTrust);
        const readable = attachments?.length && uploads ? await uploads(attachments) : [];
        // «✦ Nueva …»: the first message says what it will create, and its draft is there before the
        // first turn (an assistant's proposal goes into it, never into a refused one made afterwards).
        const text = automate ? newAutomation!.prompt(automate, b.text, req) : b.text;
        const id = await sessions.create({
          ...b,
          // A `/battuta:` line from the box is a normal session that keeps the recipe as a mark for
          // its deliveries: it resolves its level as a session, never as a recipe.
          ...(b.recipe && !automate ? { levelType: 'session' as const } : {}),
          text,
          // If it never starts, the box gets the person's words back, without the phrase.
          ...(automate ? { name: b.name ?? nameFrom(b.text), draftText: b.text, battutaContext: true as const, beforeFirstTurn: (made: string) => newAutomation!.start(made, automate) } : {}),
          ...(readable.length ? { readable } : {}),
        });
        sendJson(res, 201, { id });
      }),
    },
    {
      // The tails of the active sessions on Sesiones' tiles (issue 189), once when the control room
      // opens: from what Battuta keeps of each chat, the end only. The live events that follow `seq`
      // reach the page as they always do; nothing is added to the sessions' list or its event.
      method: 'GET', path: '/api/session-tails', access: 'session',
      handler: guard(async (c) => {
        const tails: Record<string, ChatItem[]> = {};
        // Each tail with the hub's seq read as it is taken: its history loads in an await, during
        // which live events go into the chat too, so a seq read before would let them in twice.
        const seqs: Record<string, number> = {};
        for (const sid of tailIds(c.url.searchParams.get('ids'), MAX_SESSION_TAILS)) {
          const v = await sessions.viewWithHistory(sid);
          if (!v) continue;
          tails[sid] = chatTail(v.items);
          seqs[sid] = lastSeq();
        }
        sendJson(c.res, 200, { seq: lastSeq(), seqs, tails });
      }),
    },
    {
      method: 'GET', path: '/api/sessions/:id', access: 'session',
      handler: guard(async (c) => {
        // seq lets the page apply only the live events that came after this snapshot.
        const seq = lastSeq();
        const v = await sessions.viewWithHistory(id(c));
        if (!v) throw new HttpError(404, 'not-found');
        sendJson(c.res, 200, { ...v, seq });
      }),
    },
    {
      method: 'POST', path: '/api/sessions/:id/messages', access: 'session',
      handler: guard(async (c) => {
        const b = await c.body(MessageSchema);
        // With a draft, the server composes the text (the person's words and the form as data); the
        // session is the same one, never a builder hidden elsewhere.
        let notSaved = false;
        if (b.automation) {
          if (!onAutomationMessage) throw new HttpError(400, 'invalid');
          await onAutomationMessage(id(c), b.text, b.mode, b.automation.form);
        } else {
          notSaved = !!(await sessions.send(id(c), b.text, b.mode)).notSaved;
        }
        sessions.answered(id(c));
        took.wrote?.(id(c), b.text);
        // In the queue but not on disk: accepted all the same, never an error, so the page
        // does not send it again; it says so.
        if (notSaved) sendJson(c.res, 202, { notSaved: true });
        else sendEmpty(c.res, 202);
      }),
    },
    {
      method: 'POST', path: '/api/sessions/:id/asks/:pid', access: 'session',
      handler: guard(async (c) => {
        const a = await c.body(AnswerSchema);
        const clean = a.kind === 'question' ? { kind: a.kind, answers: a.answers, ...(a.other ? { other: a.other } : {}) } : { ...a, ...(a.message === undefined ? {} : { message: a.message }) };
        const r = await sessions.answer(id(c), c.params.pid!, clean as Parameters<SessionManager['answer']>[2]);
        if (r.ruleId) onRuleSaved();
        onAnswer?.(id(c), { kind: a.kind, ...(a.kind === 'permission' ? { decision: a.decision } : {}) });
        if (a.kind === 'question') took.answered?.(id(c));
        sendJson(c.res, 200, r);
      }),
    },
    {
      method: 'POST', path: '/api/sessions/:id/interrupt', access: 'session',
      handler: guard(async (c) => { await c.body(Empty); await sessions.interrupt(id(c)); sendEmpty(c.res, 202); }),
    },
    {
      method: 'POST', path: '/api/sessions/:id/model', access: 'session',
      handler: guard(async (c) => { await sessions.setModel(id(c), (await c.body(ModelSchema)).model); sendEmpty(c.res, 204); }),
    },
    {
      method: 'POST', path: '/api/sessions/:id/effort', access: 'session',
      handler: guard(async (c) => { const b = await c.body(EffortSchema); await sessions.setEffort(id(c), b.effort, b.ultracode); sendEmpty(c.res, 204); }),
    },
    {
      method: 'POST', path: '/api/sessions/:id/mode', access: 'session',
      handler: guard(async (c) => { const { mode } = await c.body(ModeSchema); checkMode(mode); await sessions.setMode(id(c), mode); sendEmpty(c.res, 204); }),
    },
    {
      method: 'POST', path: '/api/sessions/:id/close', access: 'session',
      handler: guard(async (c) => {
        await c.body(Empty);
        await sessions.close(id(c));
        // «Cerrar» asked by the person (never a failed start or a crash): what follows a close of theirs.
        // A session that only waited for its first message, with nothing of the person's, goes: the
        // answer says so, so the page offers no «Deshacer» (there is nothing to reopen).
        const removed = await Promise.resolve(onPersonClosed?.(id(c))).catch(() => false);
        if (removed) sendJson(c.res, 200, { removed: true });
        else sendEmpty(c.res, 204);
      }),
    },
    ...([
      ['reopen', (i: string) => sessions.reopen(i)],
      ['archive', (i: string) => sessions.archive(i)],
      ['unarchive', (i: string) => sessions.unarchive(i)],
      ['stop-orphan', (i: string) => sessions.stopOrphan(i)],
    ] as const).map(([action, fn]): Route => ({
      method: 'POST', path: `/api/sessions/:id/${action}`, access: 'session',
      handler: guard(async (c) => { await c.body(Empty); await fn(id(c)); sendEmpty(c.res, 204); }),
    })),
    {
      // A 409 with `closed: true`: closed as asked, but not deleted (its process did not end in time).
      method: 'POST', path: '/api/sessions/:id/remove', access: 'session',
      handler: guard(async (c) => { const { close } = await c.body(RemoveSchema); await sessions.remove(id(c), { close }); sendEmpty(c.res, 204); }),
    },
    {
      method: 'POST', path: '/api/sessions/:id/tasks/:tid/stop', access: 'session',
      handler: guard(async (c) => { await c.body(Empty); await sessions.stopTask(id(c), c.params.tid!); sendEmpty(c.res, 202); }),
    },
    {
      method: 'POST', path: '/api/sessions/:id/seen', access: 'session',
      handler: guard(async (c) => { const b = await c.body(SeenSchema); sendJson(c.res, 200, await sessions.markSeen(id(c), { left: b.left === true })); }),
    },
    {
      method: 'POST', path: '/api/sessions/:id/seen/restore', access: 'session',
      handler: guard(async (c) => { const b = await c.body(SeenRestoreSchema); await sessions.restoreSeen(id(c), b.before, b.unanswered); sendEmpty(c.res, 204); }),
    },
    // «Vistas sin contestar»: «Listo» on one, «Listo todas», and their Deshacer.
    {
      method: 'POST', path: '/api/sessions/:id/unanswered/done', access: 'session',
      handler: guard(async (c) => { await c.body(Empty); sendJson(c.res, 200, { before: await sessions.unansweredDone(id(c)) }); }),
    },
    {
      method: 'POST', path: '/api/unanswered/done-all', access: 'session',
      handler: guard(async (c) => { await c.body(Empty); sendJson(c.res, 200, { entries: await sessions.unansweredDoneAll() }); }),
    },
    {
      method: 'POST', path: '/api/unanswered/restore', access: 'session',
      handler: guard(async (c) => { await sessions.unansweredRestore((await c.body(UnansweredSchema)).entries); sendEmpty(c.res, 204); }),
    },
    {
      method: 'POST', path: '/api/sessions/:id/rename', access: 'session',
      handler: guard(async (c) => { await sessions.rename(id(c), (await c.body(RenameSchema)).name); sendEmpty(c.res, 204); }),
    },
    {
      method: 'POST', path: '/api/sessions/:id/parent', access: 'session',
      handler: guard(async (c) => { await sessions.setParent(id(c), (await c.body(ParentSchema)).parentId); sendEmpty(c.res, 204); }),
    },
    {
      method: 'POST', path: '/api/sessions/:id/interrupted', access: 'session',
      handler: guard(async (c) => { await sessions.resendInterrupted(id(c), (await c.body(ResendSchema)).send); sendEmpty(c.res, 202); }),
    },
    {
      // «Reintentar» after a failed start or turn: once, however many clicks or tabs.
      method: 'POST', path: '/api/sessions/:id/retry', access: 'session',
      handler: guard(async (c) => { await c.body(Empty); await sessions.retryTurn(id(c)); sendEmpty(c.res, 202); }),
    },
    {
      method: 'POST', path: '/api/sessions/:id/queue/:qid/send', access: 'session',
      // `notSaved`: sent, but the queue without it is not on disk; never an error, so it is not sent again.
      handler: guard(async (c) => { await c.body(Empty); const r = await sessions.sendQueued(id(c), c.params.qid!); took.sentQueued?.(id(c)); if (r.notSaved) sendJson(c.res, 202, { notSaved: true }); else sendEmpty(c.res, 202); }),
    },
    {
      method: 'POST', path: '/api/sessions/:id/queue/:qid/discard', access: 'session',
      handler: guard(async (c) => { await c.body(Empty); const r = await sessions.discardQueued(id(c), c.params.qid!); if (r.notSaved) sendJson(c.res, 200, { notSaved: true }); else sendEmpty(c.res, 204); }),
    },
    {
      // «Cancelar» on a message still on its way: 204 withdrawn; 409 `already-taken` once the engine took it.
      method: 'POST', path: '/api/sessions/:id/messages/:mid/cancel', access: 'session',
      handler: guard(async (c) => {
        await c.body(Empty);
        if (!/^local-[A-Za-z0-9-]{1,80}$/.test(c.params.mid!)) throw new HttpError(404, 'not-found');
        if (!(await sessions.cancelMessage(id(c), c.params.mid!))) throw new HttpError(409, 'already-taken');
        sendEmpty(c.res, 204);
      }),
    },
  ];
}
