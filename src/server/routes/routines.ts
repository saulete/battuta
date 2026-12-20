import { z } from 'zod';
import { KNOWN_ASSISTANTS, type AssistantId } from '../../shared/assistants.ts';
import { HttpError, sendEmpty, sendJson, type Route } from '../http.ts';
import type { Effort } from '../../shared/events.ts';
import { RunChoiceSchema, AcceptChoiceSchema, PageDraftSchema, PageChoiceSchema, ROUTINE_MODES, NOTIFY, RunGoing, routineRecipe, type Routines, type Routine, type Scheduled } from '../../core/routines.ts';
import { parseCron, nextRun } from '../../shared/cron.ts';
import { MAX_VALUE } from '../../shared/recipes.ts';
import type { RepoTrustPendingView, RepoTrustStateView, RoutineCodeView, RoutineRecipeRef, RoutinesView, RoutineTemplateView, RunGoingView } from '../../shared/api.ts';

const Empty = z.object({}).passthrough();
/** «Pedir un cambio»: `replace` after the person said yes to replacing an open draft; the folder's trust answer. */
const ChangeBody = z.object({ replace: z.boolean().optional(), reload: z.boolean().optional(), folderTrust: z.literal('without').optional() }).strict();
/** «Probar ahora una vez» on a card: what the card says, and the answers to its two questions. */
const TryProposalBody = AcceptChoiceSchema.extend({ replace: z.boolean().optional(), folderTrust: z.literal('without').optional() });
/** A session id as every route that takes one: letters, digits and hyphens, at most 80. */
const SessionIdSchema = z.string().regex(/^[A-Za-z0-9-]{1,80}$/);
const RoutineChange = z.object({
  name: z.string().min(1).max(200).optional(),
  prompt: z.string().min(1).max(20_000).optional(),
  schedule: z.string().max(200).refine((s) => parseCron(s) !== null, 'bad-schedule').optional(),
  missed: z.enum(['once', 'skip']).optional(),
  notify: z.enum(NOTIFY).optional(),
  paused: z.boolean().optional(),
  /** How the runs work: Claude Code's model or effort with null; never Plan. */
  model: z.string().min(1).max(300).nullable().optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable().optional(),
  permissionMode: z.enum(ROUTINE_MODES).optional(),
  where: z.enum(['main', 'worktree']).optional(),
  /** Which assistant runs it; null: Claude Code. */
  assistant: z.enum(KNOWN_ASSISTANTS).nullable().optional(),
  /** Another of the person's projects: the same routine moves there (spec 6). */
  projectPath: z.string().min(1).max(4096).optional(),
  /** The version the form read: a change over an older one is refused with the routine as it is. */
  rev: z.number().int().nonnegative().optional(),
  /** The value each text was written over: checked instead of the version when it names them all. */
  over: z.object({ name: z.string().max(200).optional(), prompt: z.string().max(20_000).optional() }).strict().optional(),
});
const ScheduleSchema = z.object({ sessionId: SessionIdSchema, text: z.string().min(1).max(200_000), at: z.number().int() });
const ScheduleEdit = z.object({ text: z.string().min(1).max(200_000).optional(), at: z.number().int().optional() });
const SeenSchema = z.object({ seen: z.boolean() });
const LaterSchema = z.object({ later: z.boolean() });
/** «Arreglarla»: the session that looks at the run and proposes the change. */
const FixRunSchema = z.object({ sessionId: SessionIdSchema });
/** «Crear» on a template's form: the project, the time, the recipe's values, and its own copy or the kit's. */
const TemplateUseSchema = z.object({
  projectPath: z.string().min(1).max(4096),
  time: z.string().max(10),
  values: z.record(z.string().max(100), z.string().max(MAX_VALUE)).optional(),
  own: z.boolean().optional(),
});
/** «Lanzar ahora»; `force` after the page asked «¿Lanzar otra a la vez?». */
const RunNowSchema = z.object({ force: z.boolean().optional() });
/** What a change by hand may still set while a change with AI is open: the pause and «Usar OpenCode». */
const OUTSIDE_THE_CHANGE: ReadonlySet<string> = new Set(['paused', 'assistant', 'model', 'effort']);
/** «Permitir» on the card of a script whose code changed: the print the card showed. */
const CodeApproval = z.object({ print: z.string().min(1).max(200) });
/** «Eliminar»; `waiting`: how many cases the page said wait for the person. */
const RemoveSchema = z.object({ waiting: z.number().int().nonnegative().optional() }).passthrough();

export interface RoutineRouteDeps {
  routines: Routines;
  /** The session with its draft of this routine open (4B): its view says so, or null. */
  editing?: (id: string) => { sessionId: string } | null;
  /** «Crear», with what the user changed on the card (model, effort, permissions, where). */
  accept: (proposalId: string, choice: z.infer<typeof AcceptChoiceSchema>) => Promise<Routine>;
  discard: (proposalId: string) => Promise<void>;
  /** «Nueva rutina» (spec 6): an AI routine from the page, with the checks of «Crear». */
  create: (draft: z.infer<typeof PageDraftSchema>, choice: z.infer<typeof PageChoiceSchema>) => Promise<Routine>;
  /**
   * The request comes from the person whose proposals these are (with a multi-user extension, its
   * sign-in says who): another one sees none, and accepts, tries or discards none (404).
   */
  owns?: (req: import('node:http').IncomingMessage) => Promise<boolean>;
  /** «Convertir en rutina» (spec 6): the fixed message to that session; `queued` if it waits its turn. */
  fromSession: (sessionId: string) => Promise<{ queued: boolean }>;
  /**
   * «Probar ahora una vez»: the proposal, as the card says, into its session's «Automatizar» draft and
   * tried there as the tab tries; nothing created. `replace`: the person said yes to replacing another
   * draft; `folderTrust`: the answer to the trust dialog.
   */
  tryOnce: (proposalId: string, input: z.infer<typeof TryProposalBody>) => Promise<{ sessionId: string; trialId: string }>;
  /**
   * Trust in a project's repository for the writes Battuta does: the repositories whose
   * worktree routines need it (Te toca), one project's state (the form's «Dónde»), and the yes.
   */
  repoTrust?: {
    pending(): Promise<RepoTrustPendingView[]>;
    state(projectPath: string): Promise<RepoTrustStateView | null>;
    trust(projectPath: string, fingerprint: string): Promise<'ok' | 'changed' | 'unknown'>;
  };
  /**
   * «Editar»: the session that created it, with its draft loaded, or a new one in its project that waits
   * for the person's first message; nothing is spent either way.
   */
  change: (id: string, o: z.infer<typeof ChangeBody>) => Promise<{ sessionId: string; continued?: true }>;
  /** A script routine's code as it is now, for the card that approves it again (404 for another kind). */
  code?: (id: string) => Promise<RoutineCodeView>;
  readLog: (runId: string) => Promise<{ text: string; truncated: boolean }>;
  sessionExists: (id: string) => boolean;
  /** Refuses a permission mode the settings do not allow, before a routine is changed to it. */
  checkMode: (mode: string | undefined) => void;
  /**
   * The effort a routine of OpenCode is saved with: translated to its model's levels, or refused
   * (an HttpError) when the model is known to take none; as given otherwise.
   */
  fitEffort?: (assistant: string | null | undefined, model: string | null | undefined, effort: Effort | null | undefined) => Promise<Effort | undefined>;
  /** A routine moved to «en un worktree»: refused with Worktrees off (module_disabled) or without git (not-a-repo), as «Crear» does. */
  checkWorktree?: (projectPath: string) => Promise<void>;
  /**
   * A routine moved to another project: one of the person's (`not-a-project`), not a forbidden place,
   * with git when it runs in a worktree, and its recipe one that launches there (without its files),
   * as «Nueva rutina» and the tab's form check a project.
   */
  checkMove?: (projectPath: string, where: 'main' | 'worktree', r: { recipe?: RoutineRecipeRef | undefined; assistant?: AssistantId | undefined }) => Promise<void>;
  /** A routine was removed (and can be restored in this run): its builder's conversation, if any, closes. */
  onRemoved?: (id: string) => Promise<void>;
  /**
   * A flow routine's cases waiting for the person: «Eliminar» is refused (409 `cards-waiting`, with
   * how many) until the page sends that number back, having said it; then its cards close as
   * «rutina borrada» (`flowRemoved`, how many) and «Deshacer» opens them again (`flowRestored`).
   */
  flowWaiting?: (id: string) => Promise<number>;
  flowRemoved?: (id: string, wasFlow: boolean) => Promise<number>;
  flowRestored?: (id: string) => Promise<number>;
  /**
   * «Incluidas en Battuta»: the templates while Rutinas and Recetas are on (none
   * otherwise), and «Crear» on one; `reused` when the person's own copy was already there.
   */
  templates?: {
    list: () => RoutineTemplateView[];
    use: (id: string, x: z.infer<typeof TemplateUseSchema>) => Promise<{ routine: Routine; reused: boolean }>;
  };
}

/** Rutinas (spec 6): local routines, scheduled messages, their runs and proposals. */
export function routineRoutes(d: RoutineRouteDeps): Route[] {
  const nf = (e: unknown) => {
    if (e instanceof Error && e.message === 'not-found') throw new HttpError(404, 'not-found');
    // Battuta lets nothing new start (about to be deployed or stopping).
    if (e instanceof Error && e.message === 'stopping') throw new HttpError(503, 'stopping');
    if (e instanceof Error && e.message === 'not-fixable') throw new HttpError(409, 'not-fixable');
    // A scheduled message already going out: neither sent again, cancelled nor edited.
    if (e instanceof Error && e.message === 'sending') throw new HttpError(409, 'sending');
    // A card's text where there can be none, or blank (spec 6).
    if (e instanceof Error && (e.message === 'no-prompt' || e.message === 'empty-prompt')) throw new HttpError(400, e.message);
    throw e;
  };
  /** Deshacer of Eliminar and Cancelar: what was removed in this run of Battuta, by id. */
  const removedRoutines = new Map<string, Routine>();
  const removedScheduled = new Map<string, Scheduled>();
  const owns = async (req: import('node:http').IncomingMessage) => (d.owns ? d.owns(req) : true);
  const own = async (req: import('node:http').IncomingMessage) => { if (!(await owns(req))) throw new HttpError(404, 'not-found'); };
  return [
    // Trust in a project's repository: before the routes with an id, which they are not.
    {
      method: 'GET', path: '/api/routines/repo-trust', access: 'session',
      handler: async ({ req, res }) => { await own(req); sendJson(res, 200, d.repoTrust ? await d.repoTrust.pending() : []); },
    },
    {
      method: 'GET', path: '/api/routines/repo-trust/state', access: 'session',
      handler: async ({ req, res, url }) => {
        await own(req);
        const path = url.searchParams.get('path');
        if (!path || path.length > 4096 || !d.repoTrust) throw new HttpError(404, 'not-found');
        const s = await d.repoTrust.state(path);
        if (!s) throw new HttpError(404, 'not-a-repo');
        sendJson(res, 200, s);
      },
    },
    {
      method: 'POST', path: '/api/routines/repo-trust', access: 'session',
      handler: async ({ req, res, body }) => {
        const b = await body(z.object({ projectPath: z.string().min(1).max(4096), fingerprint: z.string().regex(/^[0-9a-f]{64}$/) }).strict());
        await own(req);
        if (!d.repoTrust) throw new HttpError(404, 'not-found');
        const r = await d.repoTrust.trust(b.projectPath, b.fingerprint);
        if (r === 'unknown') throw new HttpError(404, 'not-found');
        if (r === 'changed') throw new HttpError(409, 'changed');
        sendEmpty(res, 204);
      },
    },
    {
      method: 'GET', path: '/api/routines', access: 'session',
      handler: async ({ req, res }) => {
        const v = d.routines.view();
        const mine = await owns(req);
        // Another person's draft is not theirs to see: no session, no «Descartar el borrador» (as proposals).
        const routines = d.editing ? v.routines.map((r) => ({ ...r, editing: mine ? d.editing!(r.id) : null })) : v.routines;
        // Nor what is the person's own: proposals, scheduled messages (their texts) and the runs that wait
        // for them, whose own routes already answer another person 404.
        const notTheirs = mine ? {} : { proposals: [], scheduled: [], attention: [], ...(v.later ? { later: [] } : {}) };
        sendJson(res, 200, { ...v, routines, ...notTheirs, ...(d.templates ? { templates: d.templates.list() } : {}) } satisfies RoutinesView);
      },
    },
    ...(d.templates ? [{
      method: 'POST' as const, path: '/api/routines/templates/:id/use', access: 'session' as const,
      handler: async ({ req, res, params, body }: Parameters<Route['handler']>[0]) => {
        await own(req);
        const b = await body(TemplateUseSchema);
        sendJson(res, 201, await d.templates!.use(params.id!, b));
      },
    }] : []),
    {
      // «Nueva rutina» (spec 6): made from the page, never a script nor another routine's change.
      method: 'POST', path: '/api/routines', access: 'session',
      handler: async ({ req, res, body }) => {
        await own(req);
        const b = await body(z.object({ draft: PageDraftSchema, choice: PageChoiceSchema.default({}) }).strict());
        sendJson(res, 200, await d.create(b.draft, b.choice));
      },
    },
    {
      // 200: the page reads `queued` from the body.
      method: 'POST', path: '/api/routines/from-session', access: 'session',
      handler: async ({ req, res, body }) => { await own(req); const b = await body(z.object({ sessionId: SessionIdSchema })); sendJson(res, 200, await d.fromSession(b.sessionId)); },
    },
    { method: 'POST', path: '/api/routines/proposals/:pid/accept', access: 'session', handler: async ({ req, res, params, body }) => { const c = await body(AcceptChoiceSchema); await own(req); sendJson(res, 200, await d.accept(params.pid!, c).catch(nf)); } },
    {
      method: 'POST', path: '/api/routines/:id/change', access: 'session',
      handler: async ({ req, res, params, body }) => { await own(req); const b = await body(ChangeBody); sendJson(res, 200, await d.change(params.id!, b)); },
    },
    {
      method: 'POST', path: '/api/routines/proposals/:pid/try', access: 'session',
      handler: async ({ req, res, params, body }) => {
        const c = await body(TryProposalBody);
        await own(req);
        sendJson(res, 200, await d.tryOnce(params.pid!, c));
      },
    },
    { method: 'GET', path: '/api/runs/:id/log', access: 'session', handler: async ({ req, res, params }) => { await own(req); sendJson(res, 200, await d.readLog(params.id!).catch(nf)); } },
    { method: 'POST', path: '/api/routines/proposals/:pid/discard', access: 'session', handler: async ({ req, res, params, body }) => { await body(Empty); await own(req); await d.discard(params.pid!).catch(nf); sendEmpty(res, 204); } },
    {
      // The schedule picker's preview: valid or not, and the next three runs on this server's clock
      // (the page's may be another zone's). Reads nothing of anyone's.
      method: 'GET', path: '/api/routines/preview', access: 'session',
      handler: async ({ req, res, url }) => {
        await own(req);
        const schedule = url.searchParams.get('schedule');
        if (schedule === null || schedule.length > 200) throw new HttpError(400, 'bad-schedule');
        if (!parseCron(schedule)) { sendJson(res, 200, { valid: false, next: [] }); return; }
        const next: number[] = [];
        for (let at = Date.now(), i = 0; i < 3; i++) { const n = nextRun(schedule, at); if (n === null) break; next.push(n); at = n; }
        sendJson(res, 200, { valid: true, next });
      },
    },
    {
      method: 'POST', path: '/api/routines/:id', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await own(req);
        const c = await body(RoutineChange.extend({ command: z.unknown().optional() }));
        // A script's command changes only through a proposal the person accepts (the session tests it
        // first): never here. Said, not dropped in silence.
        if (c.command !== undefined) throw new HttpError(400, 'command-by-proposal');
        const { command: _command, rev, over, ...rest } = c;
        // A name is kept without outer spaces, as the form compares it.
        const change = rest.name !== undefined ? { ...rest, name: rest.name.trim() } : rest;
        const current = d.routines.view().routines.find((x) => x.id === params.id);
        if (!current) throw new HttpError(404, 'not-found');
        // Its own project is no move: nothing to look at, nothing to bind again.
        if (change.projectPath === current.projectPath) delete change.projectPath;
        // A change with AI is open in a session: a save by hand waits, as its fields do on screen, with
        // its version or without. Only the pause and «Usar OpenCode» (assistant, model, effort) still go.
        if (d.editing?.(current.id) && (c.rev !== undefined || Object.keys(change).some((k) => !OUTSIDE_THE_CHANGE.has(k)))) throw new HttpError(409, 'editing');
        // The text by hand: only an AI routine's own, not a script's nor one that launches a recipe, and
        // never empty. Checked here, not in `update`, which a proposal's «Crear» also goes through.
        if (change.prompt !== undefined) {
          const r = current;
          if (r.kind !== 'ai' || r.recipe !== undefined) throw new HttpError(400, 'no-prompt');
          if (!change.prompt.trim()) throw new HttpError(400, 'empty-prompt');
        }
        if (change.name !== undefined && !change.name) throw new HttpError(400, 'empty-name');
        d.checkMode(change.permissionMode);
        // A change of effort, model or assistant: the effort as the runs would take it.
        if (d.fitEffort && (change.effort !== undefined || change.model !== undefined || change.assistant !== undefined)) {
          const r = current;
          const effort = change.effort !== undefined ? change.effort : r.effort;
          const fitted = await d.fitEffort(change.assistant !== undefined ? change.assistant : r.assistant, change.model !== undefined ? change.model : r.model, effort);
          if (effort && fitted !== effort) change.effort = fitted ?? null;
        }
        // A recipe's files are the old project's: moved, it goes without them, as the tab's form does.
        const held = routineRecipe(current) ?? undefined;
        const recipe = change.projectPath !== undefined && held?.attachments?.length ? (({ attachments: _gone, ...kept }) => kept)(held) : undefined;
        if (change.projectPath !== undefined) await d.checkMove?.(change.projectPath, change.where ?? current.where ?? 'main', { recipe: recipe ?? held, assistant: current.assistant ?? undefined });
        else if (change.where === 'worktree') await d.checkWorktree?.(current.projectPath);
        // The version it read goes with the change and is checked inside `update`, synchronously and
        // right before the write: nothing can slip between the check and the save. One over an older
        // routine is refused with the routine as it is, never written over a change made meanwhile.
        // A text that names the value it was written over is checked on that value, so a selector saved
        // just before (its answer not yet come) does not refuse it; only when it names every field.
        const byValue = over !== undefined && Object.keys(change).length > 0 && Object.keys(change).every((k) => Object.hasOwn(over, k));
        await d.routines.update(params.id!, { ...change, ...(recipe ? { recipe } : {}), ...(rev !== undefined ? { rev } : {}), ...(byValue ? { over } : {}) }).catch((e: unknown) => {
          if (e instanceof Error && e.message === 'rev-changed') throw new HttpError(409, 'changed', { routine: d.routines.view().routines.find((x) => x.id === params.id) });
          if (e instanceof Error && e.message === 'bypass-off') throw new HttpError(409, 'bypass-off');
          if (e instanceof Error && e.message === 'assistant-model') throw new HttpError(400, 'assistant-model');
          if (e instanceof Error && e.message === 'forbidden') throw new HttpError(400, 'forbidden');
          if (e instanceof Error && e.message === 'flow-moves') throw new HttpError(409, 'flow-moves');
          return nf(e);
        });
        // A save by hand gets the version it left: the form sends that one next time.
        if (rev !== undefined) sendJson(res, 200, { rev: d.routines.view().routines.find((x) => x.id === params.id)?.rev ?? 0 });
        else sendEmpty(res, 204);
      },
    },
    {
      method: 'POST', path: '/api/routines/:id/run', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await own(req);
        const b = await body(RunNowSchema);
        try {
          sendJson(res, 200, await d.routines.runNow(params.id!, b.force === true));
        } catch (e) {
          // A run of it still goes: since when, and its session, for the page's question.
          if (e instanceof RunGoing) { sendJson(res, 409, { error: 'running', runId: e.run.id, at: e.run.at, sessionId: e.run.sessionId ?? null } satisfies RunGoingView); return; }
          nf(e);
        }
      },
    },
    // A script routine whose code changed (spec 6): its code as it is now, and the person's yes to it.
    {
      method: 'GET', path: '/api/routines/:id/code', access: 'session',
      handler: async ({ req, res, params }) => {
        await own(req);
        if (!d.code) throw new HttpError(404, 'not-found');
        sendJson(res, 200, await d.code(params.id!).catch(nf));
      },
    },
    {
      method: 'POST', path: '/api/routines/:id/code', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await own(req);
        const { print } = await body(CodeApproval);
        await d.routines.approveCode(params.id!, print).catch((e: unknown) => {
          if (e instanceof Error && e.message === 'changed') throw new HttpError(409, 'changed');
          return nf(e);
        });
        sendEmpty(res, 204);
      },
    },
    {
      method: 'POST', path: '/api/routines/:id/remove', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await own(req);
        const b = await body(RemoveSchema);
        const waiting = (await d.flowWaiting?.(params.id!)) ?? 0;
        if (waiting > 0 && b.waiting !== waiting) { sendJson(res, 409, { error: 'cards-waiting', waiting }); return; }
        const r = await d.routines.remove(params.id!);
        if (!r) throw new HttpError(404, 'not-found');
        removedRoutines.set(r.id, r);
        await d.onRemoved?.(r.id);
        const closed = (await d.flowRemoved?.(r.id, r.kind === 'flow')) ?? 0;
        if (closed) sendJson(res, 200, { closed }); else sendEmpty(res, 204);
      },
    },
    {
      method: 'POST', path: '/api/routines/:id/restore', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await own(req);
        await body(Empty);
        // Claimed before the first await: two «Deshacer» at once restore once, the other finds nothing.
        const r = removedRoutines.get(params.id!);
        if (!r) throw new HttpError(404, 'not-found');
        removedRoutines.delete(r.id);
        try { await d.routines.restore(r); } catch (e) { removedRoutines.set(r.id, r); throw e; }
        await d.flowRestored?.(r.id);
        sendEmpty(res, 204);
      },
    },
    { method: 'POST', path: '/api/runs/:id/seen', access: 'session', handler: async ({ req, res, params, body }) => { await own(req); await d.routines.markSeen(params.id!, (await body(SeenSchema)).seen); sendEmpty(res, 204); } },
    {
      method: 'POST', path: '/api/runs/:id/fix', access: 'session',
      handler: async ({ req, res, params, body }) => { await own(req); await d.routines.fixRun(params.id!, (await body(FixRunSchema)).sessionId).catch(nf); sendEmpty(res, 204); },
    },
    // «Para luego» / «Ya está» (Te toca): what waits for the person is refused.
    {
      method: 'POST', path: '/api/runs/:id/later', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await own(req);
        const { later } = await body(LaterSchema);
        await d.routines.setLater(params.id!, later).catch((e: unknown) => { if (e instanceof Error && e.message === 'waits') throw new HttpError(409, 'waits'); nf(e); });
        sendEmpty(res, 204);
      },
    },
    {
      method: 'POST', path: '/api/scheduled', access: 'session',
      handler: async ({ req, res, body }) => {
        await own(req);
        const b = await body(ScheduleSchema);
        if (!d.sessionExists(b.sessionId)) throw new HttpError(404, 'not-found');
        sendJson(res, 201, await d.routines.schedule(b.sessionId, b.text, b.at));
      },
    },
    { method: 'POST', path: '/api/scheduled/:id', access: 'session', handler: async ({ req, res, params, body }) => { await own(req); await d.routines.editScheduled(params.id!, await body(ScheduleEdit)).catch(nf); sendEmpty(res, 204); } },
    { method: 'POST', path: '/api/scheduled/:id/send', access: 'session', handler: async ({ req, res, params, body }) => { await own(req); await body(Empty); await d.routines.sendScheduledNow(params.id!).catch(nf); sendEmpty(res, 202); } },
    {
      method: 'POST', path: '/api/scheduled/:id/cancel', access: 'session',
      handler: async ({ req, res, params, body }) => { await own(req); await body(Empty); const s = await d.routines.cancelScheduled(params.id!).catch(nf); if (!s) throw new HttpError(404, 'not-found'); removedScheduled.set(s.id, s); sendEmpty(res, 204); },
    },
    {
      method: 'POST', path: '/api/scheduled/:id/restore', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await own(req);
        await body(Empty);
        const s = removedScheduled.get(params.id!);
        if (!s) throw new HttpError(404, 'not-found');
        removedScheduled.delete(s.id);
        try { await d.routines.restoreScheduled(s); } catch (e) { removedScheduled.set(s.id, s); throw e; }
        sendEmpty(res, 204);
      },
    },
  ];
}
