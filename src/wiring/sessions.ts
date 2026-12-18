import { sessionKeptEraser } from '../core/project-erase/index.ts';
import { randomUUID } from 'node:crypto';
import pkg from '../../package.json' with { type: 'json' };
import { join } from 'node:path';
import { SessionError, SessionManager, type SessionManagerDeps } from '../core/sessions.ts';
import type { AppOptions } from '../wiring.ts';
import type { Engine } from '../engine/engine.ts';
import { transcriptTitle } from '../engine/transcript.ts';
import type { ToolKind } from '../shared/acp.ts';
import type { SessionSummary } from '../shared/api.ts';
import { makeT, type Lang } from '../shared/i18n/t.ts';
import { CLAUDE, providersInUse } from '../shared/models.ts';
import type { Builders } from '../core/builders.ts';
import type { Drafts } from '../core/drafts.ts';
import type { Gate } from '../core/gate.ts';
import { TurnReserve, type Levels } from '../core/levels/index.ts';
import { makeWorktree, dropWorktree, type NewWorktreeDeps } from '../core/new-worktree.ts';
import type { Providers } from '../core/providers/index.ts';
import type { Routines } from '../core/routines.ts';
import type { Team } from '../core/team/index.ts';
import { TrashUnsaved } from '../core/trash.ts';
import type { TrialPieces } from '../core/trial-pieces.ts';
import type { Usage } from '../core/usage.ts';
import type { Worktrees } from '../core/worktrees.ts';
import type { startGateway } from '../mcp/gateway.ts';
import { ChatLog } from '../system/chat-log.ts';
import { createTracing, type Tracing } from '../core/tracing/index.ts';
import { Connectors } from '../core/connectors.ts';
import type { SpawnConnector } from '../mcp/client.ts';
import { agentEnv } from '../system/agent-process.ts';
import { forbiddenPlace } from '../system/changed-files.ts';
import { NO_ENCLOSURE, detectEnclosure } from '../system/enclose.ts';
import { sessionClaudePath } from '../system/claude-cli.ts';
import { FilesError } from '../system/files.ts';
import { projectInstructions, type FolderTrust } from '../system/folder-trust/index.ts';
import { gitRun } from '../system/git.ts';
import type { GitShim } from '../system/git-shim.ts';
import { editedWorktrees } from '../system/worktree-marker.ts';
import type { createAccess } from './access.ts';
import type { Audit } from './audit.ts';
import type { AssistantDoors } from './assistant-registry.ts';
import type { Boot } from './boot.ts';
import type { Door } from './door.ts';
import type { createEngine } from './engine.ts';
import type { createLibrary } from './library.ts';
import type { Page } from './page.ts';
import type { PersonGit } from './person-git.ts';
import type { createProjects } from './projects.ts';
import type { createRecords } from './records.ts';
import type { StartSettings } from './settings.ts';
import { terminate } from '../system/process.ts';
import { removeTree } from '../system/agent-folders.ts';
import type { CopiedRecipeFiles } from '../system/recipe-files.ts';
import { firstReadyAssistant, type AssistantId } from '../shared/assistants.ts';

/** The kinds of a tool call that change files: where they land, a worktree is Battuta's. */
const CHANGES: ReadonlySet<ToolKind> = new Set<ToolKind>(['edit', 'delete', 'move']);

type Phase<F extends (...a: never[]) => unknown> = Awaited<ReturnType<F>>;

/**
 * What the sessions' options use of the app: its parts and stores, each one as the app made it. A
 * part made or set after the sessions (a getter in the app's object) is read when it is used, as
 * the closures of the app did before.
 */
export interface SessionsWiring {
  opts: Pick<AppOptions, 'sessionsStore' | 'engine' | 'nativeNotifications' | 'folderTrust'>;
  env: Boot['env'];
  paths: Pick<Boot['paths'], 'battutaHome' | 'userHome'>;
  notifyPerson: Boot['notifyPerson'];
  settings: StartSettings['settings'];
  modules: StartSettings['modules'];
  forbidden: SessionManagerDeps['forbidden'];
  bypassAllowed: SessionManagerDeps['allowBypass'];
  hub: Door['hub'];
  onPublished: (type: string, data: unknown) => void;
  personGit: PersonGit;
  gitShim: GitShim;
  reader: Phase<typeof createProjects>['reader'];
  projects: Phase<typeof createProjects>['projects'];
  transcriptOf: Phase<typeof createProjects>['transcriptOf'];
  historyRead: SessionManagerDeps['history'];
  transcriptSince: SessionManagerDeps['transcriptSince'];
  ownPieces: Phase<typeof createLibrary>['ownPieces'];
  creationOfPiece: Phase<typeof createLibrary>['creationOfPiece'];
  recipes: Phase<typeof createLibrary>['recipes'];
  coordinatorCap: Phase<typeof createLibrary>['coordinatorCap'];
  copiesFor: Phase<typeof createLibrary>['copiesFor'];
  trash: Phase<typeof createAccess>['trash'];
  rules: Phase<typeof createAccess>['rules'];
  secrets: Phase<typeof createAccess>['secrets'];
  claudeEngine: Engine;
  attachedRead: SessionManagerDeps['attachedFile'];
  generated: Phase<typeof createRecords>['generated'];
  /** The apps: what a session of one of their projects did out there (nothing for any other session). */
  appsActivity: (sessionId: string, e: import('../shared/events.ts').EngineEvent) => void;
  /** The limits a project's app holds its sessions to (null: none). */
  projectLimits: NonNullable<SessionManagerDeps['projectLimits']>;
  freeTools?: SessionManagerDeps['freeTools'];
  /** «Confiar en lo que hago en mi ordenador»: the person's access core, for each session. */
  trusted: NonNullable<SessionManagerDeps['trusted']>;
  ownWorktree: Phase<typeof createRecords>['ownWorktree'];
  changing: Phase<typeof createRecords>['changing'];
  linked: Phase<typeof createRecords>['linked'];
  turnTexts: Phase<typeof createRecords>['turnTexts'];
  tracing: Tracing;
  builders: Builders;
  drafts: Drafts;
  gate: Gate;
  levels: Levels;
  providers: Providers;
  usage: Usage;
  folderTrust: FolderTrust;
  chatLog: ChatLog;
  trialPieces: TrialPieces;
  claudeAuth: SessionManagerDeps['claudeAuth'];
  onCatalog: SessionManagerDeps['onCatalog'];
  /** The register of the assistants: each one's switch, engine and launch. */
  assistants: AssistantDoors;
  readiness: () => { ready: readonly AssistantId[] };
  recheckEngine: () => Promise<void>;
  sessionContext: NonNullable<SessionManagerDeps['startContextFor']>;
  sessionTools: SessionManagerDeps['tools'];
  pendingNow: () => readonly { sessionId: string; name: string }[];
  limitsChanged: () => void;
  // Made or set after the sessions: read when used.
  readonly sessions: SessionManager;
  readonly sessionsRef: SessionManager | null;
  readonly teamRef: Team | null;
  readonly gateway: Phase<typeof startGateway> | null;
  readonly routines: Routines;
  readonly worktrees: Worktrees;
  readonly newWorktreeDeps: NewWorktreeDeps;
  readonly afterClose: (record: { cwd: string; projectPath: string }) => Promise<void>;
  readonly publishEditingViews: () => void;
  readonly stopDraftScripts: ((sessionId: string) => Promise<void>) | null;
  readonly lang: Lang;
  readonly catalog: { models: ReturnType<NonNullable<SessionManagerDeps['catalogModels']>> };
  readonly startup: ReturnType<NonNullable<SessionManagerDeps['globalStartup']>>;
  readonly engineChecks: number;
  readonly resolvedClaude: Parameters<typeof sessionClaudePath>[0];
  /** This session's folder for the other files of its recipes, and the copy for an OpenCode launch. */
  readonly opencodeRecipeFilesDir: (sessionId: string) => string;
  readonly opencodeRecipeFiles: (sessionId: string, r: { name: string; folder?: string }) => Promise<CopiedRecipeFiles>;
}

/** The options of the app's SessionManager (spec 5), in the order the app gives them. */
export function sessionManagerOptions(wire: SessionsWiring): SessionManagerDeps {
  return {
    // sessions.json not written: Estado says it while it lasts.
    onSaveFailure: (f) => wire.hub.publish('sessions-save', { failure: f }),
    ...(wire.opts.sessionsStore?.writeJson ? { writeJson: wire.opts.sessionsStore.writeJson } : {}),
    ...(wire.opts.sessionsStore?.saveRetryMs ? { saveRetryMs: wire.opts.sessionsStore.saveRetryMs } : {}),
    lostProposalsOf: (id) => wire.pendingNow().filter((p) => p.sessionId === id).map((p) => p.name),
    // The bounded list the title's icons and the cards read; the tab's GET has the whole one.
    automations: (id) => (wire.builders.automationFor(id)?.creations ?? []).slice(0, 12).map((l) => {
      const rid = l.key.slice(2);
      if (l.key.startsWith('l-')) return wire.creationOfPiece(l, wire.ownPieces.get(rid));
      const saved = (l.saved as { name?: unknown } | undefined)?.name;
      const routine = wire.routines.view().routines.find((r) => r.id === rid);
      // A routine deleted since: it says so, and the marks leave it out.
      return { kind: 'routine' as const, id: rid, name: routine?.name ?? (typeof saved === 'string' ? saved : ''), ...(routine ? {} : { missing: true as const }) };
    }),
    // An open draft, for the cards: whether it holds something, and the proposal waiting in it.
    automationDraft: (id) => {
      const d = wire.builders.draftFor(id);
      // Inline, not draftHolds: this can be asked while the app is still being built.
      const proposal = d?.proposal?.id ?? d?.pieceProposal?.id;
      return d && (!!d.form || !!proposal || d.trials.length > 0) ? { ...(proposal ? { proposal } : {}) } : null;
    },
    // A session deleted: its reads switch, the copies of the files its answers named, its trace and
    // the other files of its recipes go with it.
    onRemoved: (id) => {
      void wire.rules.setReads(id, false);
      wire.tracing.forget(id);
      void wire.linked.forget(id).catch((e: unknown) => console.error('linked copies:', e));
      void removeTree(wire.opencodeRecipeFilesDir(id)).catch((e: unknown) => console.error('recipe files:', e));
    },
    onEngineEvent: (id, cwd, e, record) => {
      wire.generated.observe(id, cwd, e);
      try { wire.appsActivity(id, e); } catch (err) { console.error('apps activity:', err); }
      // Each turn, as a trace to the address of Ajustes › Datos › Trazas (nothing while it is off).
      try { wire.tracing.observe(record, e); } catch (err) { console.error('tracing:', err); }
      // What the answers of the turn say, any assistant alike; at its end, a copy of the files they name.
      const said = wire.turnTexts.observe(id, e);
      const projectPath = said ? wire.sessionsRef?.view(id)?.summary.projectPath : undefined;
      if (said && projectPath && wire.modules.on('deliverables')) {
        void wire.linked.keepTurn({ sessionId: id, cwd, projectPath, messages: said.messages, cards: said.cards }).catch((err: unknown) => console.error('linked copies:', err));
      }
      // A «worktree nuevo» is known when its process starts: Battuta made it, so it is Battuta's.
      if (e.type === 'init' && e.cwd && e.cwd !== cwd) {
        const projectPath = wire.sessionsRef?.view(id)?.summary.projectPath;
        if (projectPath) wire.ownWorktree(e.cwd, projectPath);
      }
      // A worktree of its repository it changes files in, also one made in mid-session (by the
      // assistant, a subagent, by hand): Battuta's, by the neutral view of each call, any assistant.
      // Only once the call is done without an error: a change denied or failed adopts nothing.
      if (e.type === 'assistant' && wire.modules.on('worktrees')) {
        for (const b of e.blocks) {
          if (b.kind !== 'tool_use' || !b.toolCall || !CHANGES.has(b.toolCall.kind)) continue;
          const paths = (b.toolCall.locations ?? []).map((l) => l.path);
          if (!paths.length) continue;
          if (wire.changing.size >= 500) wire.changing.delete(wire.changing.keys().next().value!);
          wire.changing.set(`${id}\0${b.id}`, paths);
        }
      }
      if (e.type === 'tool-result') {
        const key = `${id}\0${e.toolUseId}`;
        const paths = wire.changing.get(key);
        wire.changing.delete(key);
        const projectPath = paths && !e.isError ? wire.sessionsRef?.view(id)?.summary.projectPath : undefined;
        if (paths && projectPath) for (const tree of editedWorktrees(paths, { cwd, projectPath })) wire.ownWorktree(tree, projectPath);
      }
    },
    // BATTUTA_ENGINE=fake runs without real sessions (development and demos; never the default).
    // Through the Library's bridge: each session gets its package.
    // And Historial's hook before each tool that may change a file.
    engine: wire.claudeEngine,
    // Each assistant's engine, providers and switch, from the register (spec 5).
    engines: wire.assistants.engines,
    assistantServes: wire.assistants.serves,
    assistantOn: wire.assistants.on,
    // Not named: the first assistant ready; Claude Code when it is, or when none is.
    defaultAssistant: () => firstReadyAssistant(wire.readiness().ready),
    resolveLaunch: (piece) => wire.levels.resolve(piece, (k, v) => makeT(wire.lang)(k, v)),
    onTurnFailed: (id, info) => void new TurnReserve({ session: (x) => wire.sessions.view(x)?.summary ?? null, next: (x) => wire.sessions.nextReserve(x), retry: (x) => wire.sessions.retryTurn(x), note: (x, text) => wire.sessions.note(x, { type: 'notice', text }), t: (k, v) => makeT(wire.lang)(k, v) }).failed(id, info),
    // The models and effort levels an assistant gives when one of its sessions opens or chooses.
    onAssistantCatalog: wire.assistants.catalog,
    onAssistantLevels: wire.assistants.levels,
    // Where it is turned on, when off: in Ajustes, or by whoever runs the server.
    assistantOffWhere: wire.assistants.offWhere,
    assistantLaunch: wire.assistants.launch,
    projectLimits: wire.projectLimits,
    ...(wire.freeTools ? { freeTools: wire.freeTools } : {}),
    trusted: wire.trusted,
    attachedFile: wire.attachedRead,
    history: wire.historyRead,
    chatLog: wire.chatLog,
    transcriptSince: wire.transcriptSince,
    projectOf: (cwd) => wire.projects.projectOf(cwd),
    forbidden: wire.forbidden,
    registry: () => wire.reader.registry({ checkStart: wire.sessions.ownedIds(), strict: true }),
    registryPresent: () => wire.reader.registryPresent(),
    terminate,
    // trash.json not written: nothing moved, and «Borrar» says why instead of a bare 500.
    // A script trial of its draft still running stops first: the draft goes to the Trash with it ended.
    // «Borrar de verdad» (a project erased for good by its app): what its assistant and Battuta keep of it.
    eraseConversation: sessionKeptEraser({ battutaHome: wire.paths.battutaHome, assistants: wire.assistants, trash: wire.trash, linked: wire.linked, builders: wire.builders, recipeFilesDir: (id) => wire.opencodeRecipeFilesDir(id) }),
    trash: { move: async (id, record, draft) => { await wire.stopDraftScripts?.(id); await wire.trash.moveSession(id, record, Date.now(), draft).catch((e: unknown) => { throw e instanceof TrashUnsaved ? new SessionError('trash-unsaved') : e instanceof FilesError && e.message === 'not-found' ? new SessionError('not-found') : e; }); } },
    // An assistant whose processes are heavier lets go of its place sooner (its entry in the register).
    hibernate: { idleMs: 30 * 60_000, maxLive: 8, idleMsFor: wire.assistants.idleMsFor },
    // Cerrar waits for the worktree rule: marked before anything resumes the session.
    // Its draft's script trial still running stops with it, and its worktree is let go.
    onClosed: async (record) => {
      await wire.stopDraftScripts?.(record.id);
      await wire.afterClose(record);
      // Its draft is gone with it: the element's page says again who is editing it.
      wire.publishEditingViews();
    },
    // A Battuta session works in this folder: its worktree, if it is one, is Battuta's.
    onStart: (cwd, projectPath) => { wire.ownWorktree(cwd, projectPath); return wire.worktrees.onSessionStart(cwd); },
    // A new worktree, for any assistant (spec 6): made here before it starts, with the same checks for
    // all (Worktrees on, a repository, no forbidden place, the repository trusted: making it runs its
    // hooks), and undone if the session is not made after all.
    newWorktree: async (cwd, name) => {
      if (!wire.modules.on('worktrees')) throw new SessionError('worktrees-off');
      const w = await makeWorktree(wire.newWorktreeDeps, cwd, name, 'remote-default').catch((e: unknown) => {
        const code = e instanceof Error ? e.message : '';
        if (code === 'no-permission') throw new SessionError('worktree-no-permission', { folder: (e as { folder?: string }).folder });
        if (code === 'name-taken') throw new SessionError('worktree-name-taken');
        throw new SessionError(['forbidden', 'not-a-repo', 'repo-untrusted', 'branch-taken', 'worktree-no-folder'].includes(code) ? code : 'worktree-failed');
      });
      return {
        cwd: w.cwd,
        undo: async () => {
          if (!(await dropWorktree(wire.newWorktreeDeps, w))) console.error(`new session: its worktree ${w.root} was not undone (something is in it); kept for the sweep`);
        },
      };
    },
    rules: wire.rules,
    // With a tab open, the page shows the notification (and keeps quiet if that session is in front);
    // with none, the operating system does, if the user turned notifications on (spec 6).
    notify: (n) => {
      if (wire.hub.subscribers > 0) wire.hub.publish('notify', n);
      else if (wire.settings.notifications === 'on' && (!wire.opts.engine || wire.opts.nativeNotifications)) wire.notifyPerson(`${n.title}`, n.body);
    },
    home: wire.paths.battutaHome,
    env: wire.env,
    ...(wire.personGit.multiUser ? { gitEnv: () => wire.personGit.env } : {}),
    pathPrefix: () => wire.gitShim.prefix(wire.env),
    // A live getter: a recheck after installing a CLI uses it for the next launch, not only in Estado.
    get claudePath() { return sessionClaudePath(wire.resolvedClaude); },
    appVersion: pkg.version,
    // A card waits for the person (or is answered): one wait in the turn, the same for every
    // assistant. The summary changes with its cards, so it says when the wait begins and ends.
    publish: (type, data) => {
      if (type === 'session') {
        // A trace never stops the summary it reads.
        try { wire.tracing.waiting((data as SessionSummary).id, (data as SessionSummary).asks.length > 0); } catch { /* no wait span */ }
      }
      wire.hub.publish(type, data); wire.onPublished(type, data);
    },
    newId: randomUUID,
    providerName: (id: string) => id === 'claude' ? 'Claude' : wire.providers.views().find((p) => p.id === id)?.name ?? id,
    claudeAuth: wire.claudeAuth,
    claudeKey: () => wire.secrets.get('claude.key'),
    globalStartup: () => wire.startup,
    recheckEngine: () => wire.recheckEngine(),
    engineChecks: () => wire.engineChecks,
    // A module that is off gives no tools; propose_session is Núcleo's (sessions).
    tools: wire.sessionTools,
    // The gateway's connector tools: the engine lets them through, and Battuta asks inside them.
    gatewayTools: ['find_tools', 'run_tool'],
    // The one connector a session sees, over the gateway; never a file of the engine's.
    mcp: () => (wire.gateway ? { url: wire.gateway.url, keyFor: wire.gateway.keyFor, rotate: wire.gateway.rotate, revoke: wire.gateway.revoke } : null),
    startContextFor: (id) => wire.sessionContext(id),
    folderTrust: {
      check: async (cwd, assistant) => {
        const c = await wire.folderTrust.check(cwd);
        return { trusted: c.trusted, fingerprint: c.fingerprint, instructions: c.trusted ? null : await projectInstructions(cwd, { home: wire.paths.userHome, assistant }).catch(() => null) };
      },
      fingerprint: async (cwd) => (await wire.folderTrust.check(cwd)).fingerprint,
      instructions: (cwd, assistant) => projectInstructions(cwd, { home: wire.paths.userHome, assistant }),
      ...(wire.opts.folderTrust?.beforeRecheck ? { beforeRecheck: wire.opts.folderTrust.beforeRecheck } : {}),
    },
    onCatalog: wire.onCatalog,
    // A reference saved with a dead Claude variant is kept and run as the alias that answers.
    catalogModels: () => wire.catalog.models,
    limitedUntil: () => wire.settings.claudeAuth === 'key' ? null : wire.usage.limitedUntil(),
    overageEnabled: () => wire.settings.claudeAuth !== 'key' && wire.usage.overageEnabled(),
    coordination: { spend: (id) => wire.coordinatorCap.spend(id), takeCopies: wire.copiesFor },
    onAsk: (id, ask) => void wire.teamRef?.notifyAsk(id, ask).catch(() => {}),
    closedToNew: () => wire.gate.closed(),
    // «Tamaño máximo de conversación» (spec 6): this person's, read again at each end of a turn.
    contextLimit: { size: () => wire.settings.defaults.contextLimit ?? null },
    inGit: async (cwd) => (await gitRun(cwd, ['rev-parse', '--is-inside-work-tree']))?.trim() === 'true',
    title: async (id) => { const c = await wire.transcriptOf(id); return c ? transcriptTitle((await wire.reader.tail(c, 256 * 1024)).lines) : null; },
    draftOf: (id) => wire.drafts.all()[id] ?? '',
    allowBypass: wire.bypassAllowed,
    // Joined whole, whatever its length: drafts.json loads it back.
    // A recipe's body for an assistant with no `/battuta:` of its own; none with Recetas off.
    // A recipe's or skill's trial launches its draft's piece, never the Library's of the same name.
    // Its other files are copied into that session's own folder first, and said: this is only asked
    // of an assistant that gets the recipe in the message, so no assistant is named here.
    recipeFor: async (name, sessionId) => {
      const trial = wire.trialPieces.recipeFor(sessionId, name);
      const r = trial ?? (wire.modules.on('recipes') ? await wire.recipes.launchBody(name) : null);
      if (!r || r === 'skill') return r ?? null;
      const copied = await wire.opencodeRecipeFiles(sessionId, r);
      return { ...r, ...(copied.files.length ? { files: copied.files } : {}), ...(copied.left.length ? { left: copied.left } : {}) };
    },
    onDraft: (id, text) => void wire.drafts.append(id, text).then(() => wire.hub.publish('drafts', wire.drafts.all()), (e: unknown) => console.error('drafts:', e)),
    onTurn: (x) => {
      void wire.usage.turn(x).catch((e: unknown) => console.error('usage:', e));
      // A Claude turn that ended well and reached the API: the rejections noticed before it are
      // over, if it did not run on extra usage. An API key has no plan limit.
      const tokens = x.usage ? x.usage.inputTokens + x.usage.outputTokens + x.usage.cacheReadTokens + x.usage.cacheCreationTokens : 0;
      if (!x.ok || x.provider !== CLAUDE || wire.settings.claudeAuth === 'key' || tokens <= 0 || x.startedAt === undefined) return;
      void wire.usage.turnOk({ since: x.startedAt, model: x.model, ...(x.overageInUse !== undefined ? { overageInUse: x.overageInUse } : {}) })
        .then((lifted) => { if (lifted) wire.limitsChanged(); }, (err: unknown) => console.error('limits:', err));
    },
    turnsOf: (id) => wire.usage.count(id),
    providerEnv: (provider, model) => wire.providers.launchEnv(provider, model),
    flatRate: (provider) => wire.providers.flatRate(provider),
    localProvider: (provider) => wire.providers.local(provider),
    providerId: (assistant, name) => wire.providers.idFor(assistant, name),
    onLimit: (e) => {
      // An API key has no Claude plan limit: the 429s of a provider are not this banner.
      if (wire.settings.claudeAuth === 'key') return;
      void wire.usage.limit(e).then((v) => { if (v) wire.limitsChanged(); }, (err: unknown) => console.error('limits:', err));
    },
    t: (k, v) => makeT(wire.lang)(k, v),
  };
}

/** Made or set after the sessions: what their options read when used. */
type Later = 'sessions' | 'sessionsRef' | 'teamRef' | 'gateway' | 'routines' | 'worktrees' | 'newWorktreeDeps' | 'afterClose'
  | 'publishEditingViews' | 'stopDraftScripts' | 'lang' | 'catalog' | 'startup' | 'engineChecks' | 'resolvedClaude';

/** What mounting the sessions uses: their options, what their load cleans, and the connectors. */
export type MountSessionsDeps = Pick<Boot, 'extension' | 'tenancy' | 'principal'> & Pick<Door, 'listen' | 'auth'> & Pick<Audit, 'writeAudit'> & {
  /** The sessions' options made before them, as the app has them (their chat log is made here). */
  parts: Omit<SessionsWiring, Later | 'chatLog' | 'forbidden' | 'tracing'> & Pick<StartSettings, 'forbidden'>;
  opts: Pick<AppOptions, 'connectors' | 'engine' | 'fetch' | 'tenancy'>;
  fakeEngine: boolean;
  access: Phase<typeof createAccess>['access'];
  proposalFile: Phase<typeof createLibrary>['proposalFile'];
  deliverables: Phase<typeof createRecords>['deliverables'];
  page: Pick<Page, 'unpinGone'>;
  /** The engine's phase: its start-up and catalog are read when used. */
  enginePhase: Pick<Phase<typeof createEngine>, 'catalog' | 'engineChecks' | 'resolvedClaude' | 'startup' | 'switches' | 'defaultModelFor'>;
  getLang: () => Lang;
  /** A closed session's worktree rule, made after the sessions. */
  afterClose: SessionsWiring['afterClose'];
  // Made or set after the sessions: read at each call.
  getSessionsRef: () => SessionManager | null;
  getTeamRef: () => Team | null;
  getGateway: () => SessionsWiring['gateway'];
  getRoutines: () => Routines;
  getWorktrees: () => Worktrees;
  getNewWorktreeDeps: () => NewWorktreeDeps;
  getPublishEditingViews: () => () => void;
  getStopDraftScripts: () => SessionsWiring['stopDraftScripts'];
  /** The app's sessions from now on: set once they are loaded and cleaned, before the connectors. */
  setSessionsRef: (sessions: SessionManager) => void;
  /** The person's connectors, set as soon as they are made (before they load): the session tools read them. */
  setConnectors: (connectors: Connectors) => void;
};

/**
 * The app's sessions (spec 5), made where the app made them and loaded in a fixed order: the reads of
 * sessions no longer there, folder trust's first look, what waits for an answer, the chat log; only
 * then are they the app's, and the connectors are made. Returns the sessions and their chat log.
 */
export async function mountSessions(d: MountSessionsDeps) {
  const { parts, opts, extension, tenancy, principal, listen, auth, writeAudit, fakeEngine, access, proposalFile, deliverables, page, enginePhase } = d;
  const { env, paths, hub, settings, forbidden, secrets, rules, folderTrust, usage, providers } = parts;
  const { switches, defaultModelFor } = enginePhase;
  // Battuta's own record of the chat of ACP sessions, in each person's data folder.
  const chatLog = new ChatLog({ dir: join(paths.battutaHome, 'chats') });
  // Traces of each turn (Ajustes › Datos › Trazas), read on each event: off by default.
  let teamRootOf: ((id: string) => string | null) | null = null;
  const tracing = createTracing({
    settings: () => settings.tracing, secrets, fetch: opts.fetch ?? fetch, version: pkg.version,
    teamRoot: (id) => teamRootOf?.(id) ?? null,
  });
  const deps = sessionManagerOptions({
    ...parts, chatLog, tracing,
    // Made or set after the sessions: read when used.
    get afterClose() { return d.afterClose; }, get catalog() { return enginePhase.catalog; },
    get engineChecks() { return enginePhase.engineChecks; }, get gateway() { return d.getGateway(); }, get lang() { return d.getLang(); },
    get newWorktreeDeps() { return d.getNewWorktreeDeps(); }, get publishEditingViews() { return d.getPublishEditingViews(); },
    get resolvedClaude() { return enginePhase.resolvedClaude; }, get routines() { return d.getRoutines(); },
    get sessions() { return sessions; }, get sessionsRef() { return d.getSessionsRef(); },
    get startup() { return enginePhase.startup; }, get stopDraftScripts() { return d.getStopDraftScripts(); },
    get teamRef() { return d.getTeamRef(); }, get worktrees() { return d.getWorktrees(); },
  });
  const sessions: SessionManager = new SessionManager(deps);
  // Uso reads the older lines (without assistant) with the sessions' register: whose session each one is.
  usage.bind({ assistantOf: (id) => sessions.assistantOf(id), flatRate: (p) => providers.flatRate(p) });
  // The coordinator at the top of a session's team: every trace of the team groups under it in the
  // destination's session view (a daughter's own session still says which it is in the trace).
  teamRootOf = (id) => {
    let at: string | undefined = id;
    const seen = new Set<string>();
    while (at && !seen.has(at)) {
      seen.add(at);
      const next: string | null | undefined = sessions.view(at)?.summary.parentId;
      if (!next) return at;
      at = next;
    }
    return id;
  };
  if (await sessions.load()) await rules.pruneReads(sessions.list().map((s) => s.id)).catch((e: unknown) => console.error('session-reads:', e));
  // Once, on the update that brings folder trust: the folders that already have sessions.
  // A session waiting to start in a new worktree never ran in its main folder: it does not count there.
  await folderTrust.migrate(sessions.list().filter((x) => x.assistant === 'claude-code' && !(x.worktree && x.cwd === x.projectPath)).map((x) => ({ cwd: x.cwd, createdAt: x.createdAt })))
    .catch((e: unknown) => console.error('folder trust: the folders already used were not looked at:', e));
  // What waited for an answer before this start comes back, checked again; none of a
  // session no longer here. Only then is each change written (a write in between would leave out
  // what is not brought back yet), and once now, so the file holds exactly what waits.
  {
    // Not read (and not set aside): it is never written over, and a restart would lose what waits now.
    await proposalFile.restoreAtStart((id) => sessions.owns(id));
  }
  // The records of sessions no longer here (deleted while Battuta was stopped, a broken delete) go.
  // Never with an index set aside, nor the record of a session kept aside: it comes back when it reads again.
  const chatLogKeeps = ((aside) => (id: string) => sessions.owns(id) || aside.has(id))(sessions.asideIds());
  if (!sessions.damage()) void chatLog.prune(chatLogKeeps).then((n) => { if (n) console.log(`chat log: removed ${n} record${n === 1 ? '' : 's'} of sessions no longer there`); }, (e: unknown) => console.error('chat log:', e));
  d.setSessionsRef(sessions);
  // Connectors: global for this person, with a switch per project. A local one starts through the
  // extension's launcher when there is one (contract 4 knows a connector); an older extension's
  // launcher does not, so local connectors do not run there and the screen says it — never a direct
  // start, which would skip the isolation of several people. Without an extension, a direct start.
  const connectorLauncher = extension && (extension.contract ?? 1) >= 4 && typeof tenancy.launcher.spawnAgent === 'function' ? tenancy.launcher : null;
  const connectorSpawn: SpawnConnector | undefined = connectorLauncher ? async (spec) => {
    const [program, ...args] = spec.command;
    if (!program) throw new Error('connector: no command');
    if (spec.enclosed && (extension?.contract ?? 1) < 6) throw new Error('connector: this extension does not enclose connectors (it is older than contract 6)');
    const handle = await connectorLauncher.spawnAgent!(principal, {
      program, args, cwd: spec.cwd ?? process.cwd(), env: agentEnv(env, spec.env ?? {}),
      label: `connector:${spec.name}`, purpose: 'connector',
      ...(spec.enclosed ? { enclosed: true, ...(spec.enclosedNetwork !== undefined ? { enclosedNetwork: spec.enclosedNetwork } : {}) } : {}),
    });
    return {
      stdin: handle.stdin, stdout: handle.stdout, ...(handle.stderr ? { stderr: handle.stderr } : {}),
      ...(handle.pid !== undefined ? { pid: handle.pid } : {}), exited: handle.exited,
      kill: (signal?: NodeJS.Signals) => handle.kill(signal),
    };
  } : undefined;
  if (extension && !connectorLauncher) console.warn('connectors: local connectors are not available with this extension (it does not declare contract 4)');
  const enclosure = opts.connectors?.enclosure ?? (extension
    ? ((extension.contract ?? 1) < 6 || !connectorLauncher?.enclosure
      ? { ...NO_ENCLOSURE, reason: (extension.contract ?? 1) < 6 ? 'extension-old' as const : 'not-covered' as const }
      : { available: true, kind: 'launcher' as const, coverage: connectorLauncher.enclosure, wrap: (c: string[]) => c })
    : fakeEngine ? NO_ENCLOSURE : await detectEnclosure());
  let connectors: Connectors | null = null;
  connectors = new Connectors(join(paths.battutaHome, 'connectors-v2.json'), {
    ...(opts.connectors ?? {}),
    legacy: join(paths.battutaHome, 'connectors.json'),
    access,
    trust: {
      trusted: (real, hash, cwd) => folderTrust.connectorTrusted(real, hash, cwd),
      decide: (real, hash) => folderTrust.decideConnector(real, hash),
    },
    audit: (name, tool) => writeAudit(async () => principal.id, `mcp ${name}__${tool}`, { wait: true }),
    ask: (r) => sessions.connectorAsk(r.sessionId, { connector: r.connector, tool: r.tool, input: r.input, fingerprints: r.fingerprints, ...(r.signal ? { signal: r.signal } : {}) }),
    battutaHome: paths.battutaHome,
    forbidden: (real) => forbiddenPlace(real, forbidden),
    secrets: opts.connectors?.secrets ?? secrets,
    allowPrivateNetworks: () => settings.allowPrivateNetworks,
    // A container or several people: this computer and the container's host are behind the same switch.
    ...(env.BATTUTA_CONTAINER === '1' || extension || opts.tenancy ? { localIsPrivate: true } : {}),
    ...(extension && (extension.contract ?? 1) < 5 ? { signInUnavailable: 'extension-old' as const } : {}),
    enclosure,
    // The one callback, with the port on a desktop: an account's server comes back here.
    redirectUrl: opts.connectors?.redirectUrl ?? (() => `${listen.publicOrigin ?? `http://127.0.0.1:${auth.port}`}/api/connectors/callback`),
    hostEnv: env,
    ...(connectorSpawn ? { spawn: connectorSpawn } : {}),
    // A remote with no way in is asked how to enter on its own (brought, or first listed); a test app
    // with a fake engine and no fake network stays off the network.
    autoDetect: opts.connectors?.autoDetect ?? !(opts.engine && !opts.connectors?.fetch),
    onChange: () => { void connectors?.view().then((v) => hub.publish('connectors', v), () => {}); },
    ...(extension && !connectorLauncher ? { localUnavailable: (extension.contract ?? 1) >= 4 ? 'extension-no-launcher' as const : 'extension-old' as const } : {}),
  });
  d.setConnectors(connectors);
  await connectors.load();
  // Rows from before each kept its routine: the ones whose session is still known take it (spec 6).
  void deliverables.fillRoutines(new Map(sessions.list().flatMap((x) => (x.routineId ? [[x.id, x.routineId] as const] : [])))).catch((e: unknown) => console.error('deliverables: could not fill the routines of rows:', e instanceof Error ? e.message : e));
  // Pins of sessions that stopped being open while Battuta was stopped; never with an index set aside.
  // A record kept aside keeps its pin too: it comes back by itself when it reads again.
  if (!sessions.damage()) { const aside = sessions.asideIds(); void page.unpinGone((id) => !aside.has(id) && sessions.view(id)?.summary.status !== 'open', (kind, value) => hub.publish(kind, value)); }
  // Once per process at start (each process serves one person): the providers in use are checked,
  // in the background, so the rail can warn before a session uses one. Free calls only. A test app
  // with a fake engine and no fake network stays off the network.
  if (!(opts.engine && !opts.fetch)) {
    // The default only when an assistant that is on uses it.
    const inUse = providersInUse((switches.claudeOn() ? defaultModelFor('claude-code') : undefined) ?? (switches.opencodeOn() ? defaultModelFor('opencode') : undefined) ?? null, sessions.list().filter((x) => x.status === 'open').map((x) => x.modelRef));
    const publish = () => hub.publish('providers', providers.views());
    // One that did not answer is looked at once more two minutes later: a second silence is a warning.
    const again = () => {
      const silent = new Set(providers.views().filter((v) => inUse.has(v.id) && v.health?.state === 'unreachable').map((v) => v.id));
      if (silent.size) setTimeout(() => void providers.checkAll({ force: true, only: (id) => silent.has(id) }).then(publish, () => {}), 120_000).unref();
    };
    if (inUse.size) void providers.checkAll({ only: (id) => inUse.has(id) }).then(() => { publish(); again(); }, () => {});
  }
  return { sessions, chatLog, tracing, setAllowedOnce: (hook: NonNullable<SessionManagerDeps['onAllowedOnce']>) => { deps.onAllowedOnce = hook; } };
}
