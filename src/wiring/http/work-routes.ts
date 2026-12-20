import { HttpError, invalidFields, type Route } from '../../server/http.ts';
import { composerRoutes } from '../../server/routes/composer.ts';
import { searchRoutes } from '../../server/routes/search.ts';
import { cloudRunRoutes } from '../../server/routes/cloud-runs.ts';
import { automationRoutes } from '../../server/routes/automations.ts';
import { routineRoutes } from '../../server/routes/routines.ts';
import { calendarRoutes } from '../../server/routes/routine-calendar.ts';
import { pythonRoutes } from '../../server/routes/python.ts';
import { dashboardRoutes } from '../../server/routes/dashboards.ts';
import { createDashboards } from '../dashboards.ts';
import { fileTrasher } from '../trash-file.ts';
import { keptPagesOf } from '../kept-pages.ts';
import { PYTHON_RELEASE } from '../../system/python/index.ts';
import { stepEnclosure } from '../python.ts';
import { ModuleDisabled } from '../../server/routes/modules.ts';
import { SessionError } from '../../core/sessions.ts';
import { SearchSuperseded, SearchUnavailable } from '../../core/search.ts';
import { PageDraftSchema } from '../../core/routines.ts';
import { KIT_LAYER } from '../../core/kit.ts';
import { TemplateError, templatesView, useTemplate } from '../../core/routine-templates.ts';
import { routineCalendar } from '../../core/routine-calendar.ts';
import type { RepoTrustPendingView, SearchHit } from '../../shared/api.ts';
import { LEGACY_ASSISTANT, firstReadyAssistant, savedAssistant } from '../../shared/assistants.ts';
import { makeT, type Key } from '../../shared/i18n/t.ts';
import { saveAttachment } from '../../system/attachments.ts';
import { branches as gitBranches } from '../../system/git-ops.ts';
import { mainCheckout } from '../../system/git.ts';
import { repoRunners } from '../../system/repo-runners.ts';
import { readTail } from '../../system/tail.ts';
import { CalendarTokenStore } from '../../system/calendar-token.ts';
import type { AppServices } from './services.ts';

/** The routes of the work itself, in the order they are served: the composer, search and Uso, the cloud runs, the automations, Rutinas and Calendario. */
export function workRoutes(s: AppServices): Route[] {
  const { paths } = s.host;
  const { hub, listen, ownsRequest } = s.door;
  const { settings, modules, assertBypassAllowed, lang, forbidden } = s.config;
  const { enginePhase, switches, readiness, usage, drafts, defaultModelFor } = s.engine;
  const { assistantRegister, fitChoiceEffort } = s.assistants;
  const { sessions } = s.sessions;
  const { library, recipes, slashMenu } = s.library;
  const { rememberUpload, deliverables, deliverablesView, panelsOpened, trash } = s.records;
  const { projects, external, mentionFiles, recentBranches, indexer, docs, cloud, baseFolder, personsFolder } = s.projects;
  const {
    builders, kindOn, automationView, publishAutomation, automationSave, automationTry, automationTryPiece, automationKeepForm, automationForgetCreation,
    automationDraft, automationDiscard, automationChange, automationTryProposal, automationSavePiece, automationPieceChange, clearTrialTimer, automationCancel,
    automationTrialLog, saveTrialRule, scriptTrials,
  } = s.automation;
  const { routines, routineEditing, routinesFit, routinePlaceForbidden, checkRoutinePlace, routineRefusal, pageAssistant, python, flowRoutines } = s.routines;
  const { folderTrust, repoTrustStateOf, trustGate } = s.trust;
  // Paneles: this person's panels, a project's spreadsheets, «Nuevo panel» and «Borrar el panel».
  const dashboards = createDashboards({
    deliverablesView, deliverables, panelsOpened, projects, mentionFiles, forbidden, sessions: () => sessions, langFor: s.ui.langFor,
    trustGate: (cwd, choice) => trustGate(cwd, firstReadyAssistant(readiness().ready), choice),
    toTrash: fileTrasher({ battutaHome: paths.battutaHome, trash }),
    routines: () => routines.view().routines, pages: keptPagesOf(deliverables),
  });
  return [
    ...dashboardRoutes({ ...dashboards, owns: ownsRequest }),
    ...composerRoutes({
      catalog: () => enginePhase.catalog,
      // The «/» menu of an open session: the same list as the box that starts one, so it is there while
      // the session sleeps (after a restart it starts on its first message); its live process completes it.
      commands: async (id) => {
        if (!sessions.owns(id)) return null;
        const v = sessions.view(id)?.summary;
        if (!v) return null;
        const live = await sessions.commands(id);
        return slashMenu(v.projectPath ?? v.cwd, v.assistant, live);
      },
      drafts,
      takesDrafts: (id) => sessions.takesDrafts(id),
      attach: async (id, name, data) => (sessions.owns(id) ? saveAttachment(paths.battutaHome, id, name, data) : null),
      // The launch box has no session yet: its files go to attachments/new/ (never a session id).
      // The name each file had, kept for the Library's examples: checked as uploaded, not rebuilt.
      attachNew: async (name, data) => { const p = await saveAttachment(paths.battutaHome, 'new', name, data); rememberUpload(p, name); return p; },
      find: async (id, q) => {
        if (!sessions.owns(id)) return null;
        const cwd = sessions.view(id)!.summary.cwd;
        const needle = q.trim().toLowerCase();
        return (await mentionFiles(cwd, q)).filter((f) => !needle || f.toLowerCase().includes(needle)).slice(0, 20);
      },
    }),
    ...searchRoutes({
      documents: { search: (q, limit) => docs.search(q, limit), status: () => docs.status() },
      search: async (q, limit) => {
        const { hits, indexing } = await indexer.search(q, limit).catch((e: unknown) => {
          // Its worker failed or is starting again: the page says so and offers to try again.
          if (e instanceof SearchUnavailable) { console.error(e.message); throw new HttpError(503, 'search-unavailable'); }
          // A newer search came while this one waited (typing): its page has already moved on.
          if (e instanceof SearchSuperseded) throw new HttpError(409, 'search-superseded');
          throw e;
        });
        const out: SearchHit[] = [];
        const live = await external.live().catch(() => []);
        for (const h of hits) {
          const mine = sessions.view(h.sessionId)?.summary;
          if (mine) { out.push({ ...h, name: mine.name, projectPath: mine.projectPath, kind: mine.origin === 'routine' ? 'automatic' : 'battuta', status: mine.status }); continue; }
          const x = await external.one(h.sessionId, live).catch(() => null);
          if (x) out.push({ ...h, name: x.name, projectPath: x.projectPath, kind: x.automatic ? 'automatic' : 'outside', status: 'outside' });
        }
        return { hits: out, indexing };
      },
      find: async (pid, q) => {
        const p = await projects.find(pid);
        if (!p) return null;
        const needle = q.trim().toLowerCase();
        // Each key typed asks again: within a few seconds the same answer, not two processes per key.
        const [files, bs] = await Promise.all([mentionFiles(p.path, q), recentBranches.get(p.path, () => gitBranches(p.path))]);
        return {
          files: needle ? files.filter((f) => f.toLowerCase().includes(needle)).slice(0, 20) : [],
          branches: bs.map((b) => b.name).filter((b) => !needle || b.toLowerCase().includes(needle)).slice(0, 10),
        };
      },
      usage: async (range, filter) => {
        // One project's, one provider's or another assistant's numbers: the index does not split the
        // outside sessions by project or provider, and they are Claude Code's; they are left out
        // (with the subagents, theirs too) and the page hides those lines.
        if (filter.project || filter.provider || (filter.assistant && filter.assistant !== 'claude-code')) return usage.view(range, { tokens: 0, sessions: 0 }, [], filter);
        const from = (await import('../../shared/usage.ts')).rangeStart(range, Date.now());
        // Without a session Battuta let go, which session is outside is all Uso needs: the totals
        // come added up from SQLite, one row per session and per agent, not every message row.
        if (!sessions.hasHandedOut()) {
          const totals = await indexer.usageTotalsSince(from).catch((e: unknown) => { if (e instanceof SearchUnavailable) { console.error(e.message); return null; } throw e; });
          if (totals) {
            const owned = new Set(sessions.ownedIds());
            const outsideSessions = totals.sessions.filter((s) => !owned.has(s.sessionId));
            const bySubagent = totals.agents.map((a) => ({ key: a.agent, tokens: a.tokens, runs: a.runs })).sort((x, y) => y.tokens - x.tokens);
            const view = usage.view(range, { tokens: outsideSessions.reduce((n, s) => n + s.tokens, 0), sessions: outsideSessions.length }, bySubagent, filter);
            return totals.indexing ? { ...view, partial: true } : view;
          }
        }
        // A handed-out session has turns that were Battuta's during a custody: only their times tell.
        // The search worker not answering now, or the index still on its first pass: Battuta's own still
        // show, and the page says the outside sessions' tokens are missing (`partial`).
        const got = await indexer.usageSince(from).catch((e: unknown) => { if (e instanceof SearchUnavailable) { console.error(e.message); return null; } throw e; });
        const all = got?.rows ?? [];
        const tok = (u: (typeof all)[number]) => u.input + u.output + u.cacheRead + u.cacheCreation;
        // A session Battuta let go: its turns while it was Battuta's are already in Battuta's own count.
        const rows = all.filter((u) => sessions.outsideTurn(u.sessionId, u.at));
        const agents = new Map<string, { tokens: number; runs: Set<string> }>();
        for (const u of all) {
          if (!u.agent) continue;
          const a = agents.get(u.agent) ?? { tokens: 0, runs: new Set<string>() };
          a.tokens += tok(u); a.runs.add(`${u.sessionId}`);
          agents.set(u.agent, a);
        }
        const bySubagent = [...agents].map(([key, a]) => ({ key, tokens: a.tokens, runs: a.runs.size })).sort((x, y) => y.tokens - x.tokens);
        const outside = { tokens: rows.reduce((s, u) => s + tok(u), 0), sessions: new Set(rows.map((u) => u.sessionId)).size };
        const view = usage.view(range, outside, bySubagent, filter);
        return !got || got.indexing ? { ...view, partial: true } : view;
      },
      sessionUsage: (id, limit) => sessions.owns(id) ? Promise.resolve({ turns: usage.series(id, limit) }) : Promise.reject(new HttpError(404, 'not-found')),
      context: (id) => (sessions.owns(id) ? sessions.contextUsage(id) : Promise.reject(new HttpError(404, 'not-found'))),
      remote: (id, on) => sessions.remoteControl(id, on).catch((e: unknown) => {
        if (e instanceof SessionError) throw new HttpError(e.code === 'not-found' ? 404 : e.code === 'forbidden' ? 400 : 409, e.code);
        throw new HttpError(502, 'remote-failed');
      }),
      cloud: { view: () => cloud.view(), refresh: () => cloud.refresh(), run: (id) => cloud.run(id), setEnabled: (id, en) => cloud.setEnabled(id, en), runs: (id) => cloud.runs(id) },
    }),
    // A cloud run's screen (spec 6): only what list_runs gave last time, never a service session.
    ...cloudRunRoutes({ savedRuns: (id) => cloud.savedRuns(id), savedRun: (id, runId) => cloud.savedRun(id, runId) }),
    ...automationRoutes({
      own: ownsRequest, kindOn, view: automationView, draft: automationDraft, keepForm: automationKeepForm, discard: automationDiscard,
      save: automationSave, savePiece: automationSavePiece, pieceChange: automationPieceChange,
      try: automationTry, tryPiece: automationTryPiece, cancelTrial: automationCancel, trialLog: automationTrialLog, saveTrialRule, forgetCreation: automationForgetCreation,
    }),
    ...routineRoutes({
      owns: ownsRequest,
      routines,
      editing: routineEditing,
      sessionExists: (id) => sessions.owns(id),
      checkMode: assertBypassAllowed,
      fitEffort: fitChoiceEffort,
      checkWorktree: async (projectPath) => {
        if (!modules.on('worktrees')) throw new ModuleDisabled('worktrees');
        if (!(await mainCheckout(projectPath))) throw new HttpError(400, 'not-a-repo');
      },
      checkMove: (projectPath, where, r) => checkRoutinePlace(projectPath, { where, recipe: r.recipe, assistant: r.assistant, fromPage: true }),
      // Deleting a routine cuts its trials; the session that made it stays open and visible, and
      // its tab and marks say the routine is gone.
      onRemoved: async (id) => {
        const key = `r-${id}`;
        const link = builders.get(key);
        // Its trials are cut too: they were spending for a routine that is gone. Those of the
        // routine's own link, and those of any session's draft that is changing it («Pedir un cambio»).
        const changes = builders.all().filter((l) => l.key.startsWith('d-') && (l.saved as { id?: unknown } | undefined)?.id === id);
        for (const holder of [...(link ? [link] : []), ...changes]) {
          for (const trial of holder.trials) {
            if (trial.endedAt) continue;
            clearTrialTimer(trial.id);
            const at = Date.now();
            if (!(await builders.beginTrialEnd(holder.key, trial.id, at))) continue;
            await builders.finishTrial(holder.key, trial.id, { status: 'interrupted', endedAt: at, durationMs: Math.max(0, at - trial.startedAt) })
              .catch((e: unknown) => console.error('builder: a trial of a removed routine was not finished:', e));
            // A script's trial: its whole process group stops (it has no session to close).
            scriptTrials.get(trial.id)?.abort();
            if (trial.sessionId) {
              const ts = sessions.view(trial.sessionId)?.summary;
              if (ts?.status === 'open') await sessions.close(trial.sessionId).catch((e: unknown) => console.error('builder: a trial session was not closed:', e));
            }
          }
        }
        for (const sid of new Set([link?.sessionId, ...changes.map((l) => l.sessionId)].filter((x): x is string => !!x))) await publishAutomation(sid);
      },
      flowWaiting: (id) => flowRoutines.waiting(id),
      flowRemoved: (id, wasFlow) => flowRoutines.removed(id, wasFlow),
      flowRestored: (id) => flowRoutines.restored(id),
      // «Incluidas en Battuta»: a template uses a kit recipe, so it needs Recetas too.
      templates: {
        list: () => (modules.on('routines') && modules.on('recipes') ? templatesView() : []),
        use: async (id, x) => {
          if (!modules.on('recipes')) throw new ModuleDisabled('recipes');
          const tr = makeT(lang.get());
          return useTemplate({
            routines, placeForbidden: routinePlaceForbidden, ownLayer: library.userLayer,
            isProject: (path) => personsFolder(path),
            check: (ref, projectPath) => recipes.check(ref, projectPath),
            copyToOwn: (name) => library.copyToOwn(KIT_LAYER, name).then(() => 'made' as const, (e: unknown) => { if (e instanceof Error && e.message === 'exists') return 'exists' as const; throw e; }),
            title: (tid) => tr(`routines.templates.${tid}.title` as Key),
            // The first assistant ready: with Claude Code not set up or off, OpenCode.
            assistant: () => firstReadyAssistant(readiness().ready),
            fits: (assistant) => routinesFit(assistant, undefined),
          }, id, x).catch((e: unknown) => { throw e instanceof TemplateError ? new HttpError(e.status, e.message) : e; });
        },
      },
      accept: async (pid, choice) => {
        const p = routines.proposal(pid);
        // Gone (or already taken): the proposal's own 404, never the routine's change refusing.
        if (!p) throw new HttpError(404, 'not-found');
        // A flow keeps the copy its card showed first (wiring/flow-routines.ts); it has no model, mode or place to choose.
        if (p.draft.kind === 'flow') {
          await checkRoutinePlace(p.projectPath, {});
          return flowRoutines.accept(pid, choice).catch(routineRefusal);
        }
        // Before git is asked anything there; the core looks again as it saves. A routine with a recipe
        // is created with its values complete, as the card filled them.
        // A change that moves its routine is checked where it goes, a project of the person's still (spec 6).
        const to = p.draft.replaces ? p.draft.projectPath : undefined;
        if (to && !(await personsFolder(to))) throw new HttpError(400, 'not-a-project');
        if (p) await checkRoutinePlace(to ?? p.projectPath, { where: choice.where ?? p.draft.where, recipe: p.draft.recipe ? { ...p.draft.recipe, ...(choice.recipe ?? {}) } : undefined, assistant: routines.settingsOf(p, choice).assistant });
        // The mode the runs would take (the card's, or the default): refused here first; the core's own check stays behind it.
        if (p) assertBypassAllowed(routines.settingsOf(p, choice).permissionMode);
        // The effort as the runs would take it: translated, or refused before anything is made.
        const run = routines.settingsOf(p, choice);
        const fitted = await fitChoiceEffort(run.assistant, run.model, run.effort);
        if (run.effort && fitted !== run.effort) choice = { ...choice, effort: fitted ?? null };
        const r = await routines.accept(pid, choice).catch((e: unknown) => {
          if (e instanceof Error && e.message === 'bypass-off') throw new HttpError(409, 'bypass-off');
          if (e instanceof Error && e.message === 'forbidden') throw new HttpError(400, 'forbidden');
          if (e instanceof Error && e.message === 'assistant-model') throw new HttpError(400, 'assistant-model');
          if (e instanceof Error && e.message === 'assistant-off') throw new HttpError(409, 'assistant-off');
          // The routine it changes was removed since it was proposed: not «the proposal is gone».
          if (e instanceof Error && e.message === 'not-found') throw new HttpError(409, 'unknown-routine');
          throw e;
        });
        if (p) sessions.note(p.sessionId, { type: 'proposal-done', id: pid, outcome: 'created' });
        return r;
      },
      create: async (draft, choice) => {
        // POST /api/routines is not under the module's `/api/routines/` gate: asked here.
        if (!modules.on('routines')) throw new ModuleDisabled('routines');
        const parsed = PageDraftSchema.safeParse(draft);
        if (!parsed.success) throw new HttpError(400, 'invalid', { fields: invalidFields(parsed.error.issues) });
        const d = parsed.data;
        const assistant = pageAssistant(choice.assistant);
        const c = { ...choice, assistant: assistant === LEGACY_ASSISTANT ? null : assistant };
        // The effort as the runs would take it: translated, or refused before anything is made.
        if (c.effort) c.effort = await fitChoiceEffort(assistant, c.model, c.effort) ?? null;
        await checkRoutinePlace(d.projectPath, { where: c.where, recipe: d.recipe, assistant, fromPage: true });
        assertBypassAllowed(routines.settingsOf({ id: 'page', sessionId: '', projectPath: d.projectPath, createdAt: 0, draft: { name: d.name, kind: 'ai', schedule: d.schedule } }, c).permissionMode);
        return routines.create(d, c).catch(routineRefusal);
      },
      discard: async (pid) => {
        const p = await routines.discard(pid);
        sessions.note(p.sessionId, { type: 'proposal-done', id: pid, outcome: 'discarded' });
      },
      // As the run would go (spec 6): the model, effort, permissions and place on the card.
      change: automationChange,
      // A script routine's code where it runs (spec 6): what «Permitir» binds it to, and which files changed.
      code: (id) => routines.codeCard(id),
      tryOnce: automationTryProposal,
      // Trust in a project's repository: worktree routines need it to make their worktree.
      repoTrust: {
        state: repoTrustStateOf,
        pending: async () => {
          const by = new Map<string, { id: string; name: string }[]>();
          for (const r of routines.view().routines) {
            if (r.where !== 'worktree' || r.paused) continue;
            by.set(r.projectPath, [...(by.get(r.projectPath) ?? []), { id: r.id, name: r.name }]);
          }
          const out: RepoTrustPendingView[] = [];
          for (const [projectPath, list] of by) {
            const s = await repoTrustStateOf(projectPath).catch(() => null);
            if (s && !s.trusted) out.push({ ...s, projectPath, routines: list });
          }
          return out;
        },
        trust: async (projectPath, fingerprint) => {
          // Only a folder of this person's (a project, or one outside every project a session or routine
          // works in), never any path: the answer is theirs, for what they saw.
          if (!(await baseFolder(projectPath))) return 'unknown';
          const root = await mainCheckout(projectPath).catch(() => null);
          const r = root ? await repoRunners(root).catch(() => null) : null;
          if (!r || r.fingerprint !== fingerprint) return 'changed';
          await folderTrust.decideRepo(r.repo, fingerprint, true);
          hub.publish('routines', routines.view());
          return 'ok';
        },
      },
      readLog: async (runId) => {
        const run = routines.run(runId);
        if (!run?.logPath) throw new Error('not-found');
        const x = await readTail(run.logPath, 256 * 1024).catch(() => { throw new Error('not-found'); });
        return { text: x.lines.join('\n'), truncated: x.truncated };
      },
      // «Convertir en rutina» and «Rutina» (spec 6): the fixed message to that same session,
      // «al acabar» if it works, resuming it if it is closed. Only Battuta's own, never a routine's run.
      fromSession: async (sessionId) => {
        const v = sessions.view(sessionId)?.summary;
        if (!v) throw new HttpError(404, 'not-found');
        if (v.origin === 'routine') throw new HttpError(409, 'routine-run');
        // What it would propose could not be saved: said now, before the session works on it.
        if (await routinePlaceForbidden(v.projectPath)) throw new HttpError(400, 'forbidden');
        // What the page is told: it waits for the turn under way (the send itself never decides by it).
        const busy = v.state === 'running' || v.state === 'starting' || v.state === 'requires_action' || v.asks.length > 0;
        // «Al acabar» always: decided before an await, «now» could cut a turn that starts meanwhile; with the session quiet it goes at once.
        await sessions.send(sessionId, makeT(lang.get())('routine.convertPrompt'), 'after').catch((e: unknown) => {
          if (e instanceof SessionError) throw new HttpError(e.code === 'not-found' ? 404 : e.code === 'forbidden' ? 400 : 409, e.code);
          throw e;
        });
        return { queued: busy };
      },
    }),
    // The Python of the steps of code, in Estado: its state and «Descargar ahora».
    ...pythonRoutes({ python, version: PYTHON_RELEASE.version, steps: stepEnclosure(python).view }),
    // Calendario: read only, from what Battuta holds now; projected as the clock would run it.
    // Its subscription is a read-only .ics with a token of its own, never the session.
    ...calendarRoutes({
      tokens: new CalendarTokenStore(paths.battutaHome),
      routines: () => routines.view().routines.filter((r) => r.kind !== 'ai' || (readiness().ready.includes(savedAssistant(r.assistant)) && routinesFit(savedAssistant(r.assistant), r.model) === null)),
      now: () => Date.now(),
      owns: ownsRequest,
      ...(listen.publicOrigin ? { publicOrigin: listen.publicOrigin } : {}),
      view: (from, to, unit) => {
        const v = routines.view();
        const { runs, kept } = routines.runsBetween(from, to);
        return routineCalendar({
          from, to, unit, now: Date.now(), runs, kept, held: routines.held(),
          routines: v.routines,
          going: v.routines.filter((r) => r.runs.some((x) => x.status === 'running' || x.status === 'asked')).map((r) => r.id),
          scheduled: v.scheduled,
          sessions: sessions.list().filter((s) => s.status === 'open' && s.crons.length),
          // Claude Code turned off: its cloud routines are not shown, its routines will not start.
          cloud: switches.claudeOn() ? cloud.view().routines : [],
          limitedUntil: settings.claudeAuth === 'key' ? null : usage.limitedUntil(),
          defaultModel: (a) => defaultModelFor(a),
          assistantOff: (r) => r.kind === 'ai' && !assistantRegister.on(savedAssistant(r.assistant)),
        });
      },
    }),
  ];
}
