import { randomBytes } from 'node:crypto';
import { keepPageSecret, pageKeys } from '../page-sources.ts';
import { fileURLToPath } from 'node:url';
import { HttpError, type Route } from '../../server/http.ts';
import { isSameMachine } from '../../server/auth.ts';
import { withBattutaContext } from '../../shared/builder-text.ts';
import { moduleRoutes, ModuleDisabled } from '../../server/routes/modules.ts';
import { serverRoutes } from '../../server/routes/server.ts';
import { selfUpdateRoutes } from '../../server/routes/self-update.ts';
import { localSignInRoutes } from '../../server/routes/local-sign-in.ts';
import { signInRoutes } from '../../server/routes/sign-in.ts';
import { activityRoutes } from '../../server/routes/activity.ts';
import { sessionRoutes } from '../../server/routes/sessions.ts';
import { folderTrustRoutes } from '../../server/routes/folder-trust.ts';
import { clientErrorRoutes } from '../../server/routes/client-errors.ts';
import { teamRoutes } from '../../server/routes/team.ts';
import { coordinationRoutes } from '../../server/routes/coordination.ts';
import { generatedRoutes } from '../../server/routes/generated.ts';
import { deliverableRoutes } from '../../server/routes/deliverables.ts';
import { pageRoutes } from '../../server/routes/pages.ts';
import { pageFrame } from '../../core/pages/index.ts';
import { folderRoutes } from '../../server/routes/folders.ts';
import { libraryRoutes } from '../../server/routes/library.ts';
import { recipeRoutes } from '../../server/routes/recipes.ts';
import { sessionProposalRoutes } from '../../server/routes/session-proposals.ts';
import { permissionRoutes } from '../../server/routes/permissions.ts';
import { revealRoutes } from '../../server/routes/reveal.ts';
import { mailRoutes } from '../../server/routes/mail.ts';
import { flowRoutes } from '../../server/routes/flows.ts';
import { flowRegisterRoutes } from '../../server/routes/flow-register.ts';
import { flowRoutineRoutes } from '../../server/routes/flow-routines.ts';
import { includedFlowRoutes } from '../../server/routes/included-flows.ts';
import { connectorRoutes } from '../../server/routes/connectors.ts';
import { providerRoutes } from '../../server/routes/providers.ts';
import { demoProjectRoutes } from '../../server/routes/demo-project.ts';
import { projectRoutes } from '../../server/routes/projects.ts';
import { projectExtrasRoutes } from '../../server/routes/project-extras.ts';
import { trashRoutes } from '../../server/routes/trash.ts';
import { claudeCodeSettingsRoutes, opencodeSettingsRoutes } from '../../server/routes/assistant-settings.ts';
import { settingsGeneralRoutes } from '../../server/routes/settings-general.ts';
import { settingsTracingRoutes } from '../../server/routes/settings-tracing.ts';
import { defaultsRoutes } from '../../server/routes/defaults.ts';
import { appRoutes } from '../../server/routes/app.ts';
import { SessionError } from '../../core/sessions.ts';
import { SystemPackagesStatusSchema } from '../../core/prefs.ts';
import { RecipeError } from '../../core/recipes.ts';
import { routineRecipe, type Routine } from '../../core/routines.ts';
import { ProposalStoreError, proposalAssistant, proposalChoiceProblem } from '../../core/session-proposals.ts';
import { shownCopy } from '../../core/deliverables-shown.ts';
import { projectId } from '../../core/projects.ts';
import { firstReadyAssistant } from '../../shared/assistants.ts';
import { makeT } from '../../shared/i18n/t.ts';
import { canonicalRef } from '../../shared/models.ts';
import { readJson } from '../../system/store.ts';
import { writeSettings } from '../../core/settings-file.ts';
import { gitAuthor, setGitAuthor } from '../../system/git.ts';
import { runChecks } from '../../system/checks.ts';
import { githubAuthor } from '../../system/gh-author.ts';
import { peerOwner } from '../../system/peer-owner.ts';
import { appRun } from '../../system/packaged.ts';
import { openCommand } from '../../system/autostart.ts';
import { transcriptToolTimes } from '../../engine/transcript.ts';
import { isFile, realPathNow, folderSize } from '../../system/fsinfo.ts';
import { fileInfo } from '../../system/deliverable-files.ts';
import { revealInFileManager } from '../../system/open.ts';
import { FilesError } from '../../system/files.ts';
import { bringFile, bringFolder, copyFolder, copyTo, rcloneStatus, listRemote } from '../../system/rclone.ts';
import { forbiddenPlace } from '../../system/changed-files.ts';
import { otherInstances } from '../../system/other-instances.ts';
import { ANONYMOUS } from '../audit.ts';
import { otherInstancesRoute } from '../other-instances.ts';
import type { AppServices } from './services.ts';

/**
 * The core's routes, in the order they are served: the server, its updates and restart, signing in,
 * the sessions and what goes with them, Entregables, Biblioteca, Recetas, the proposals, permissions,
 * mail, tasks, connectors, providers and projects.
 */
export function coreRoutes(s: AppServices): Route[] {
  const { env, container, extension, install, selfRoot, serverHome, paths } = s.host;
  const { opts } = s;
  const { auth, hub, listen, localSignIn, localDialogAvailable, passkeys, ownsRequest, administers, principal, writeAudit } = s.door;
  const { settings, settingsFile, modules, forbidden, connectedFolders, assertBypassAllowed, checks, personGit, personChecks, firstTime } = s.config;
  const { langFor } = s.ui;
  const { enginePhase, readiness, providers, modelServed, refreshStartup } = s.engine;
  const { assistantRegister, fitChoiceEffort } = s.assistants;
  const { sessions, tookPart, connectors, tasks, activity, transcriptOf, reader, coordinatorCap, team, rules, access, allRules, mail } = s.sessions;
  const keys = pageKeys({ access, secrets: s.engine.secrets ?? null });
  const { library, recipes, sessionProposals, libraryViewWithEditing, recipesViewWithEditing, askLibrary } = s.library;
  const { deliverables, linked, linkedAnswer, generated, deliverablesView, deliverablesOpened, changeDeliverable, refreshDeliverable, refreshPageRow, refreshPageNamed, outside, asSessionError } = s.records;
  const { projects, projectDelete, external, demoProject } = s.projects;
  const { builderAnswerHook, kindOn, runAutomationMessage, automationDraft, dropClosedWaiting } = s.automation;
  const { routines, flowCards, flowRegister, flowRoutines, flowSessions, includedFlows } = s.routines;
  const { trustRouteDeps, trustGate } = s.trust;
  const { worktrees } = s.worktrees;
  const { whatWorks, selfUpdate, releaseUpdate, releaseRoutes, restartRoutes, restartPrep, gate } = s.updates;
  return [
    ...moduleRoutes(modules, () => firstTime.settle()),
    ...serverRoutes({
      view: async () => ({
        container,
        publicOrigin: listen.publicOrigin ?? null,
        packages: settings.systemPackages,
        status: container ? await readJson(`${serverHome}/system-packages.json`, SystemPackagesStatusSchema.nullable(), () => null) : null,
        busy: whatWorks().length > 0,
        waitingFor: whatWorks(),
        gitAuthor: personGit.multiUser ? personGit.current : await gitAuthor(env),
        ...gate.state(),
      }),
      server: container || !!listen.publicOrigin || !!extension || !!opts.tenancy,
      savePackages: async (packages) => { settings.systemPackages = packages; await writeSettings(settingsFile, settings); },
      saveGitAuthor: async (name, email) => {
        if (personGit.multiUser) await personGit.save(name, email);
        else if (!(await setGitAuthor(name, email))) return false;
        checks.set(await runChecks(personGit.ghEnvFor(env), enginePhase.resolvedClaude, personChecks));
        hub.publish('checks', checks.get());
        return true;
      },
      // With one person, this Battuta's own environment; with several, not offered: that gh is the administrator's.
      ...(personGit.multiUser ? {} : { githubAuthor: () => githubAuthor(env) }),
      restart: () => (opts.onRestart ?? opts.onShutdown)?.(),
      gate,
      administers,
    }),
    ...selfUpdateRoutes(selfUpdate, { closing: () => restartPrep.view().kind === 'close', administers }),
    ...releaseRoutes(administers),
    ...restartRoutes({ selfUpdate, releaseUpdate }),
    ...localSignInRoutes({
      service: localSignIn,
      dialogAvailable: localDialogAvailable,
      sameMachine: (req) => isSameMachine({ method: req.method ?? 'POST', headers: req.headers, remoteAddress: req.socket.remoteAddress }, auth),
      owner: opts.localSignIn?.owner ?? ((req) => peerOwner(req.socket.remotePort ?? 0, req.socket.localPort ?? auth.port)),
    }),
    ...signInRoutes({
      passwordHome: extension?.auth ? null : serverHome, passkeys, auth, userName: listen.publicOrigin ? new URL(listen.publicOrigin).hostname : 'battuta', app: install === 'app',
      // The sign-in page is seen before signing in and the command's paths carry the system's user
      // name: only to this machine (the check of «Mostrar en el Finder»), never on a server, in a
      // container or with an extension. The app only from its place, through its stable entry.
      openCommand: async (req) => {
        if (container || listen.publicOrigin || extension || opts.tenancy) return null;
        if (!isSameMachine({ method: req.method ?? 'GET', headers: req.headers, remoteAddress: req.socket.remoteAddress }, auth)) return null;
        const app = install === 'app' ? await appRun(env, selfRoot) : null;
        if (install === 'app' && (app?.place !== 'ok' || !app.entry)) return null;
        const command = app?.entry ? [app.entry] : [process.execPath, fileURLToPath(new URL('../../main.ts', import.meta.url))];
        return openCommand({ platform: process.platform, command, ...(env.BATTUTA_HOME ? { battutaHome: serverHome } : {}) });
      },
    }),
    ...activityRoutes({
      owns: (id) => sessions.owns(id),
      running: (id) => sessions.view(id)?.summary.state === 'running',
      view: (id, opts) => activity.view(id, opts),
      changes: (id, opts) => activity.changes(id, opts),
    }),
    ...sessionRoutes(sessions, () => hub.lastSeq, () => hub.publish('permissions', allRules()), {
      // The user took part (spec 6): the cap starts again for the session and for its coordinator,
      // and what was written to one that answers goes, as a copy, with its coordinator's next message.
      wrote: (id, text) => tookPart(id, text),
      answered: (id) => tookPart(id),
      // «Enviar ahora», also on an answer the cap held: the user's own choice, never a silent bypass.
      sentQueued: (id) => tookPart(id),
    }, assertBypassAllowed, async (list) => recipes.attachmentsOf({ uploaded: list }, paths.battutaHome, false).catch((e: unknown) => {
      if (e instanceof RecipeError) throw new HttpError(400, 'bad-attachment');
      throw e;
    }), (cwd, assistant, choice) => trustGate(cwd, assistant ?? firstReadyAssistant(readiness().ready), choice), (id, a) => builderAnswerHook()?.(id, a),
    (id, text, mode, form) => runAutomationMessage(id, text, mode, form),
    // A session «Editar» opened, closed by the person before a word of theirs: it goes once closed.
    // Whether the closed session went (it only waited, with nothing of the person's): the answer says so.
    (id) => dropClosedWaiting(id).catch((e: unknown) => { console.error('automation: a closed waiting session stayed:', e); return false; }),
    // «✦ Nueva …»: the phrase of the kind, in the request's language, and its draft before the first turn.
    {
      // The person's words in their block, the only part the chat paints; Battuta's context after it.
      prompt: (kind, what, req) => withBattutaContext(what, makeT(langFor(req))(`automate.newPrompt.${kind}`)),
      // A flow is written in the project's folder and proposed with its card: no draft of the tab.
      // Its drawing takes only a flow it creates or changes: the ones its folder (a new worktree's
      // too) already had are listed now, before its first turn.
      start: async (id, kind) => {
        if (kind !== 'flow') { await automationDraft(id, kind); return; }
        const cwd = sessions.view(id)?.summary.cwd;
        return cwd ? { flowsAtStart: await flowRoutines.flowsNow(cwd), flowDraft: {} } : undefined;
      },
      on: (kind) => kindOn(kind === 'flow' ? 'routine' : kind),
    }, paths.battutaHome, (p) => worktrees.forProject(p)),
    ...folderTrustRoutes(trustRouteDeps),
    // A page error, scrubbed, into the server's log (spec 4).
    ...clientErrorRoutes(),
    ...teamRoutes({ view: () => team.view(), has: (id) => !!sessions.view(id), setEnabled: (id, e) => team.setEnabled(id, e), settings: () => team.settingsView(), saveSettings: (p) => team.saveSettings(p), stop: (id) => team.stop(id), changed: () => hub.publish('team', team.view()) }),
    ...coordinationRoutes({
      view: () => coordinatorCap.view(),
      has: (id) => !!sessions.view(id),
      // «Seguir» (spec 6): the cap starts again and what it held in the coordinator's queue goes.
      reset: (id) => coordinatorCap.reset(id),
      releaseHolds: (id) => sessions.releaseCapHolds(id),
    }),
    ...generatedRoutes({
      session: (id) => sessions.view(id)?.summary ?? null,
      // The first time, also the turns from before Battuta watched it, from its transcript.
      earlier: async (id) => { const c = await transcriptOf(id); return c ? transcriptToolTimes((await reader.tail(c, 16 * 1024 * 1024)).lines) : []; },
      list: (id, cwd, earlier) => generated.list(id, cwd, earlier),
    }),
    // «Páginas»: the box, from the engine the page build left next to the page (read at each request,
    // so «Actualizar» serves the new one), and a page's data brought up to date when it is opened.
    ...pageRoutes({
      frame: async () => {
        const [js, css] = await Promise.all([s.updates.assets('page-engine.js'), s.updates.assets('page-engine.css')]);
        return js && css ? pageFrame(js.body.toString('utf8'), css.body.toString('utf8')) : null;
      },
      refresh: refreshPageRow,
      owns: ownsRequest,
      refreshNamed: refreshPageNamed,
      keepSecret: async (name, origin, value) => {
        const secrets = s.engine.secrets;
        if (!secrets || secrets.kind === 'env') return 'env';
        await keepPageSecret(secrets, name, origin, value);
        return 'kept';
      },
    }),
    ...deliverableRoutes({
      view: deliverablesOpened, change: changeDeliverable, refresh: refreshDeliverable, owns: ownsRequest,
      // A chat card's copy: this person's register only, the asked path only compared with it.
      inTrash: (q) => deliverables.inTrash(q.id, q.sessionId),
      // A copy's pieces, by its row's id or a link's copy's: only this person's register and links.
      bundle: async (id) => {
        const own = await deliverables.bundleView(id);
        if (own) return own;
        const e = linked.byId(id);
        return e?.bundle && e.copy ? deliverables.bundleViewOf(e.bundle, e.copy.file) : null;
      },
      asset: async (id, src) => {
        const own = await deliverables.assetOf(id, src);
        if (own) return own;
        const e = linked.byId(id);
        return e?.bundle && e.copy ? deliverables.assetIn(e.bundle, e.copy.file, src) : null;
      },
      linked: (q) => linkedAnswer(q),
      shown: async (q) => (modules.on('deliverables') ? shownCopy({
        marked: deliverables.marked(), copyOf: (r) => deliverables.copyOf(r), realPath: realPathNow, isFile,
        fileInfo: (abs) => fileInfo(abs), discarded: (path, m) => deliverables.isDiscarded(path, m), piecesChanged: (id) => deliverables.piecesChanged(id),
      }, q) : null),
      // «Mostrar en el Finder / Explorador»: only with the browser on this machine, never in the
      // container (spec 6). The kept copy, else the original while it is there. A copy kept under its
      // hash is not shown by a name nobody knows: its folder of copies opens instead.
      reveal: async (req, id) => {
        if (container || !isSameMachine({ method: req.method ?? 'POST', headers: req.headers, remoteAddress: req.socket.remoteAddress }, auth)) throw new HttpError(403, 'not-local');
        const v = await deliverablesView({ id });
        const row = [...v.delivered, ...v.suggested].find((r) => r.id === id);
        const rec = row ? deliverables.marked().find((r) => r.id === id) : undefined;
        const copy = row?.kept && rec ? deliverables.copyOf(rec) : null;
        const target = copy ? (row?.hashed ? copy.root : copy.abs) : row?.exists ? row.path : null;
        if (!target) throw new HttpError(404, 'not-found');
        await (opts.reveal ?? revealInFileManager)(target);
      },
      // Estado: what the kept copies take (a lower bound when the disk is slow).
      usage: () => folderSize(deliverables.root, { deadlineMs: 3000 }),
      // «Borrar»: also in the container, where it is the only way to take a copy out.
      act: (target, action) => deliverables.act(target, action),
      restoreStates: (items) => deliverables.restoreStates(items),
      // «Recuperar»: out of «Superados»; also in the container.
      // «Separar» and its «Deshacer»: a family by name parted, or joined again.
      separate: async (paths) => (modules.on('deliverables') ? deliverables.separate(paths) : []),
      join: async (paths) => (modules.on('deliverables') ? deliverables.join(paths) : 0),
      recover: async (id) => (modules.on('deliverables') ? deliverables.recover(id) : false),
      remove: async (id, whole) => {
        if (!modules.on('deliverables')) return null;
        // Entregables' «Borrar»: the whole document; Te toca's «Descartar»: that content.
        try { return await (whole ? deliverables.removeDocument(id) : deliverables.remove(id)); } catch (e) {
          // Files refused the copy (a link put in its place, gone meanwhile): said, nothing moved.
          if (e instanceof FilesError) throw new HttpError(e.message === 'not-found' ? 404 : 403, e.message);
          throw e;
        }
      },
    }),
    ...folderRoutes({
      store: connectedFolders,
      forbidden,
      rclone: () => rcloneStatus(env),
      list: (o) => listRemote({ ...o, env }),
      project: async (path) => { const p = await projects.find(projectId(path)); return p?.exists ? { path: p.path } : null; },
      bring: (o) => bringFile(o, (from, to) => copyTo({ rclone: o.rclone, from, to, env })),
      upload: (o) => copyTo({ rclone: o.rclone, from: o.from, to: o.to, env }),
      bringFolder: (o) => bringFolder(o, (from, to) => copyFolder({ rclone: o.rclone, from, to, env })),
    }),
    ...libraryRoutes({
      owns: ownsRequest,
      view: libraryViewWithEditing,
      pieceText: (layer, kind, name) => library.pieceText(layer, kind, name),
      // Editable: a skill or recipe of «Tuya», not a link, with a form the editor can show whole; a recipe
      // only with Recetas on (else saving it would turn it into a skill).
      pieceEdit: async (layer, kind, name) => {
        const v = layer === library.userLayer && kind === 'skill' ? await library.editView(name) : null;
        const editable = !!v && !v.problems?.length && (v.kind !== 'recipe' || modules.on('recipes'));
        return { etag: editable ? v!.etag : null, editable };
      },
      editView: (name) => library.editView(name),
      // A recipe only with Recetas on (a skill saves with Skills alone, which gates every /api/library route).
      save: async (x) => {
        if (x.kind === 'recipe' && !modules.on('recipes')) throw new ModuleDisabled('recipes');
        // A recipe of «Tuya» saved as a skill with Recetas off would lose its form without anyone choosing it.
        if (x.mode === 'change' && !modules.on('recipes') && (await library.editView(x.name))?.kind === 'recipe') throw new ModuleDisabled('recipes');
        return library.saveFromPage(x);
      },
      proposals: () => library.proposals(),
      setEnabled: (kind, name, on) => library.setEnabled(kind, name, on),
      remove: (kind, name) => library.remove(kind, name),
      ask: askLibrary,
      // A recipe needs Recetas too (one brought back while it is off is not saved).
      accept: async (id) => { if (library.proposal(id)?.draft.recipe && !modules.on('recipes')) throw new ModuleDisabled('recipes'); const p = await library.accept(id); sessions.note(p.sessionId, { type: 'skill-proposal-done', id, outcome: 'saved' }); return p; },
      discard: async (id) => { const p = library.discard(id); sessions.note(p.sessionId, { type: 'skill-proposal-done', id, outcome: 'discarded' }); },
      exportZip: () => library.exportZip(),
      importZip: (zip) => library.importZip(zip),
    }),
    ...recipeRoutes({
      owns: ownsRequest,
      view: recipesViewWithEditing,
      launch: (x) => {
        assertBypassAllowed(x.permissionMode);
        return recipes.launch(x).catch(asSessionError);
      },
      setModelMayUse: (name, on) => library.setModelMayUse(name, on),
      copyToOwn: (layer, name) => library.copyToOwn(layer, name), keepMine: (name) => recipes.keepMine(name),
      routineValues: async (id, fill) => {
        if (!modules.on('routines')) throw new ModuleDisabled('routines');
        const r = routines.view().routines.find((x) => x.id === id);
        const ref = r ? routineRecipe(r as Routine) : null;
        if (!r || !ref) throw new HttpError(404, 'not-found');
        const next = { ...ref, ...(fill.values ? { values: { ...ref.values, ...fill.values } } : {}), ...(fill.attachments ? { attachments: fill.attachments } : {}), ...(fill.indications !== undefined ? { indications: fill.indications } : {}) };
        const problem = await recipes.check(next, r.projectPath);
        if (problem) throw new RecipeError(problem.error, problem.missing);
        await routines.update(id, { recipe: next });
      },
    }),
    ...sessionProposalRoutes({
      owns: ownsRequest,
      list: () => sessionProposals.list(),
      // «Lanzar» (spec 6): a new session of the proposer's project that answers to it.
      accept: async (id, choice) => {
        assertBypassAllowed(choice.permissionMode);
        // With the proposer's assistant unless the card names one: what it cannot take is
        // refused here, in words for the card, before anything is made.
        const waiting = sessionProposals.list().find((x) => x.id === id);
        const assistant = proposalAssistant(choice, (waiting && sessions.view(waiting.sessionId)?.summary) || {});
        const problem = proposalChoiceProblem(assistant, choice, (provider) => providers.serves(provider, 'opencode'));
        if (problem) throw new HttpError(problem === 'not-for-assistant' ? 400 : 409, problem);
        // The effort as the model would take it: translated, or refused before anything is made.
        if (assistant === 'opencode' && choice.effort) choice = { ...choice, effort: await fitChoiceEffort(assistant, choice.model, choice.effort) };
        // Its assistant turned off: said as such before anything, never as a proposer «closed» while its
        // process is still being let go.
        if (waiting && !assistantRegister.on(assistant)) throw new HttpError(409, 'assistant-unavailable');
        // The model chosen on the card exists for this person: never a launch with a name
        // the session wrote that nobody serves.
        if (assistant === 'claude-code' && choice.model && !(await modelServed(choice.model))) throw new HttpError(409, 'model-unavailable');
        // Its folder's settings, not trusted: the card asks first, as a new session does.
        if (waiting) await trustGate(waiting.projectPath, assistant, choice.folderTrust);
        const { proposal, result } = await sessionProposals.accept(id, async (p) => {
          const coordinator = sessions.view(p.sessionId)?.summary;
          if (!coordinator) throw new HttpError(404, 'not-found');
          if (coordinator.status !== 'open') throw new HttpError(409, 'coordinator-closed');
          // Its answers would not reach it (send refuses both): as setParent refuses them (spec 6).
          if (coordinator.state === 'orphan' || coordinator.alsoOutside) throw new HttpError(409, 'coordinator-outside');
          // Its first message is the coordinator's, and the chat says so.
          // With the proposer's assistant unless the card names one: never the default of the moment.
          const { folderTrust: _ft, ...launch } = choice;
          return sessions.create({ cwd: p.projectPath, text: p.draft.prompt, ...(p.draft.name ? { name: p.draft.name } : {}), parentId: p.sessionId, ...launch, assistant: proposalAssistant(choice, coordinator), from: coordinator.name });
        }).catch((e: unknown) => {
          // Not taken off the disk: nothing launched, it still waits.
          if (e instanceof ProposalStoreError) throw new HttpError(500, 'store-failed');
          // create() looks at the proposer again after its awaits: the same words as the check above.
          if (e instanceof SessionError && e.code === 'closed') throw new HttpError(409, 'coordinator-closed');
          if (e instanceof SessionError && (e.code === 'orphan' || e.code === 'also-outside')) throw new HttpError(409, 'coordinator-outside');
          if (e instanceof SessionError) throw new HttpError(e.code === 'stopping' ? 503 : e.code === 'not-found' ? 404 : e.code === 'not-a-repo' || e.code === 'bad-folder' || e.code === 'forbidden' ? 400 : 409, e.code, e.extra);
          if (e instanceof Error && e.message === 'not-found') throw new HttpError(404, 'not-found');
          throw e;
        });
        sessions.note(proposal.sessionId, { type: 'session-proposal-done', id, outcome: 'launched', sessionId: result });
        return { sessionId: result };
      },
      discard: (id) => { const p = sessionProposals.discard(id); sessions.note(p.sessionId, { type: 'session-proposal-done', id, outcome: 'discarded' }); },
    }),
    ...permissionRoutes(rules, hub, access, allRules, async (change) => {
      // A mailbox's `no` to reading stops its watcher now, and lifting it starts it again; a page's source takes its keys with it.
      await Promise.all([connectors()?.syncModes(), mail.restartWatches(), change.removed ? keys.removed(change.removed) : change.restored ? keys.restored(change.restored) : null]);
    }), ...revealRoutes({ server: container || !!listen.publicOrigin, local: (req) => isSameMachine({ method: req.method ?? 'POST', headers: req.headers, remoteAddress: req.socket.remoteAddress }, auth), reveal: opts.reveal ?? revealInFileManager }),
    // A key of its own per process, not the master token: rotating that one must not bless a body ticket.
    ...mailRoutes(mail, { secret: randomBytes(32).toString('base64url'), person: principal.id }),
    ...flowRoutes({
      cards: flowCards,
      owns: ownsRequest,
      routineOf: (id) => {
        const r = routines.view().routines.find((x) => x.id === id);
        return r ? { name: r.name, projectPath: r.projectPath } : null;
      },
    }),
    ...flowRegisterRoutes({ register: flowRegister, owns: ownsRequest, lang: (req) => langFor(req) }),
    ...flowRoutineRoutes({
      owns: ownsRequest, card: (pid) => flowRoutines.card(pid), tryProposal: (pid, brakes) => flowRoutines.tryProposal(pid, brakes),
      routineView: (id) => flowRoutines.routineView(id), confirm: (id, print) => flowRoutines.confirm(id, print), choose: (id, c) => flowRoutines.choose(id, c), stepModel: (id, step, model) => flowRoutines.setStepModel(id, step, model), session: (id, o) => flowSessions.open(id, o), hint: (id) => flowSessions.hint(id),
      restoreVersion: (id, vid) => flowRoutines.restoreVersion(id, vid),
      memory: (id) => flowRoutines.memory(id), memoryReset: (id) => flowRoutines.memoryReset(id), memoryBack: (id) => flowRoutines.memoryBack(id),
      // The session's own folder (its worktree, if it has one), and only a session Battuta keeps.
      sessionDraft: async (sid) => { const v = sessions.owns(sid) ? sessions.view(sid)?.summary : null; return v ? flowRoutines.sessionDraft(v.cwd, v.flowsAtStart ?? v.createdAt) : null; },
    }),
    ...includedFlowRoutes({
      owns: ownsRequest,
      list: () => includedFlows.list(), card: (id, choice) => includedFlows.card(id, choice), use: (id, b) => includedFlows.use(id, b),
      demo: (id, confirm) => includedFlows.demo(id, confirm), removeDemo: (id) => includedFlows.removeDemo(id),
    }),
    ...tasks.routes(),
    ...connectorRoutes(connectors()!, {
      hub, lang: (req) => langFor(req), claudeHome: paths.claudeHome, env, battutaHome: paths.battutaHome, forbidden: (real) => forbiddenPlace(real, forbidden),
      audit: ({ ok }) => writeAudit(async () => (ok ? principal.id : ANONYMOUS), 'GET /api/connectors/callback', { wait: ok }),
      home: () => listen.publicOrigin ?? `http://127.0.0.1:${auth.port}`,
      // Mail's sign-ins come back through the same callback.
      peers: [{
        name: 'mail',
        pending: (state) => mail.pendingSignIn(state),
        finish: async (code, state) => { await mail.finishSignIn(code, state); },
        refused: (state, error, description) => mail.refusedSignIn(state, error, description),
      }],
    }),
    ...providerRoutes(providers, hub, refreshStartup),
    ...demoProjectRoutes(demoProject, hub, { projects: () => projects.scan() }),
    ...projectRoutes(projects, hub, {
      vcs: () => modules.on('vcs'), remover: projectDelete, deleted: () => external.invalidate(), userHome: paths.userHome,
      // Battuta's sessions in folders that are no project: «Fuera de proyecto».
      sessions: () => sessions.list(),
      // The first time's one screen: Mi Espacio, and «Empezar» answering it whole (wiring/first-run.ts).
      firstTime,
    }),
    ...outside.routes,
  ];
}

/**
 * The routes that go last in the core's list, as they always have: a project's extras, the Trash,
 * each assistant's settings in Ajustes, the general settings and defaults, other Battutas and the app's own.
 */
export function coreTailRoutes(s: AppServices): Route[] {
  const { env, container, extension, install, selfRoot, serverHome, paths, core, appVersion } = s.host;
  const { opts } = s;
  const { auth, hub, listen, othersSeen, canClose, administers } = s.door;
  const { settings, settingsFile, modules, forbidden, checks, lang } = s.config;
  const { page, brand, state, langFor, keepBrowserLang } = s.ui;
  const { enginePhase, switches, drafts, sdkStore, secrets, usage, freeModels, levelCatalogs, refreshStartup, assistantSettings, assistantServes } = s.engine;
  const { opencodeBinary, programView, opencodeModels, opencodeLevels, opencodeSettings, refreshFreeList, oneSwitchAtATime, opencodeChanged, opencodeTurnOn, opencodeTurnOff, claudeCodeRoutesDeps } = s.assistants;
  const { sessions, sessionsRef, coordinatorCap, tracing } = s.sessions;
  const { library } = s.library;
  const { restoreTrash, trash, outside } = s.records;
  const { projects, external, sizeCache, pollLive, getLastShown } = s.projects;
  const { builders } = s.automation;
  const { worktrees } = s.worktrees;
  const { setAppToken } = s;
  return [
    ...projectExtrasRoutes({ projects, external, worktrees, sizeCache, sessions, trash, outside, cloneDir: () => settings.cloneDir ?? paths.cloneDir, pollLive, lastShown: getLastShown }),
    ...trashRoutes({ trash, restoreTrash, sessions, builders, drafts, external, hub, lang: () => lang.get(), battutaHome: paths.battutaHome, forbidden }),
    ...opencodeSettingsRoutes({ view: opencodeSettings, on: switches.opencodeOn, available: switches.opencodeAvailable, binary: opencodeBinary, program: programView, models: opencodeModels, levels: opencodeLevels, freeModels, settings: assistantSettings, changed: opencodeChanged, refreshFreeList, turnOn: opencodeTurnOn, turnOff: opencodeTurnOff, oneAtATime: oneSwitchAtATime }),
    ...claudeCodeSettingsRoutes(claudeCodeRoutesDeps),
    ...settingsTracingRoutes({ tracing, settings, settingsFile, administers }),
    ...settingsGeneralRoutes({ env, selfRoot, serverHome, main: fileURLToPath(new URL('../../main.ts', import.meta.url)), container, lang, page, settings, settingsFile, paths, forbidden, account: () => enginePhase.catalog.account, library, projects, coordinatorCap, hub, administers }),
    ...defaultsRoutes({ settings, save: () => writeSettings(settingsFile, settings), canonicalModel: (ref) => canonicalRef(ref, enginePhase.catalog.models), catalogs: levelCatalogs, dropBypass: () => sessions.dropBypass(), assistantServes, publish: (view) => hub.publish('defaults', view), refreshStartup: () => void refreshStartup() }),
    otherInstancesRoute({
      container, publicOrigin: listen.publicOrigin ?? null, multiUser: !!extension || !!opts.tenancy,
      seen: othersSeen, look: () => (opts.otherInstances ?? otherInstances)(),
    }),
    ...appRoutes({
      state, langFor, keepBrowserLang, extension, core, modules, auth, listen, canClose, container, install, appVersion,
      page, brand, sessions: sessionsRef, settings, settingsFile, checks, enginePhase, refreshStartup, sdkStore, secrets, usage,
      fetch: () => opts.fetch, serverHome, setAppToken, onShutdown: () => opts.onShutdown?.(), hub,
    }),
  ];
}
