import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { Library } from '../core/library.ts';
import { Recipes } from '../core/recipes.ts';
import { SessionProposals } from '../core/session-proposals.ts';
import { ProposalStore } from '../core/proposal-store.ts';
import { ProposalFile } from '../server/proposal-file.ts';
import { CoordinatorCap } from '../core/coordinator-cap.ts';
import { DEFAULT_MESSAGES } from '../core/team/index.ts';
import { launchCommands } from '../core/launch-commands.ts';
import { validSkillName } from '../shared/skill-format.ts';
import { kitDirFor } from '../core/kit.ts';
import { hasAutomation, isTrialSummary } from '../shared/automation-place.ts';
import { proposalMark } from '../shared/proposal-cards.ts';
import type { PieceIntoDraft } from '../core/library-tools.ts';
import type { Builders } from '../core/builders.ts';
import { ASSISTANT_COMMANDS } from '../engine/assistant-commands.ts';
import { makeT, type Lang } from '../shared/i18n/t.ts';
import { launchLabels } from '../shared/recipes.ts';
import type { EventHub } from '../server/events.ts';
import type { Paths } from '../system/paths.ts';
import type { Settings } from '../core/prefs.ts';
import type { Modules } from '../core/modules.ts';
import type { Projects } from '../core/projects.ts';
import type { SessionManager } from '../core/sessions.ts';
import type { taskWiring } from '../server/task-wiring.ts';
import type { AssistantId } from '../shared/assistants.ts';
import type { CommandOption } from '../shared/api.ts';
import type { BuilderLink, AutomationKind, PieceDraft } from '../core/builders.ts';

export interface LibraryDeps {
  paths: Paths;
  settings: Settings;
  modules: Modules;
  forbidden: string[];
  projects: Projects;
  hub: EventHub;
  getLang: () => Lang;
  getSessions: () => SessionManager | null;
  getBuilders: () => Builders | null;
  inBuilderQueue: <T>(key: string, run: () => Promise<T>) => Promise<T>;
  publishAutomation: (sessionId: string) => Promise<void>;
  tasks: { proposals: ReturnType<typeof taskWiring>['proposals'] };
}

export async function createLibrary(d: LibraryDeps) {
  // Biblioteca: Battuta's own folder of skills, and its bridge to Claude Code (see core/library-bridge.ts).
  const library = new Library({
    // The kit in the person's language now, only with Recetas on.
    kit: () => (d.modules.on('recipes') ? kitDirFor(d.getLang()) : null),
    dir: join(d.paths.battutaHome, 'library'), historyDir: join(d.paths.battutaHome, 'library-history'), workDir: join(d.paths.battutaHome, 'tmp', 'library'),
    claudeSkillsDir: join(d.paths.claudeHome, 'skills'), forbidden: d.forbidden,
    projects: async () => (await d.projects.list()).filter((p) => p.exists && !p.hidden).map((p) => ({ path: p.path, name: p.name })),
    newId: randomUUID,
  });
  await library.init();
  /** «Tuya»'s recipes and skills by name, for what reads them without waiting (the cards' icons). */
  const ownPieces = new Map<string, { recipe: boolean; title?: string }>();
  const refreshOwnPieces = async (): Promise<void> => {
    const list = await library.layerPieces().catch((e: unknown) => { console.error('library: «Tuya» could not be read:', e); return null; });
    if (!list) return;
    ownPieces.clear();
    for (const p of list) if (p.kind === 'skill' && validSkillName(p.name)) ownPieces.set(p.name, { recipe: p.recipe, ...(p.title ? { title: p.title } : {}) });
  };
  await refreshOwnPieces();
  library.onChange((what) => { if (what === 'pieces') void refreshOwnPieces(); });
  /** A recipe or skill a session made, as the tab and the cards list it: by its title, and missing once it left «Tuya». */
  const creationOfPiece = (l: BuilderLink, now: { recipe: boolean; title?: string } | undefined) => {
    const name = l.key.slice(2);
    const kind: AutomationKind = now ? (now.recipe ? 'recipe' : 'skill') : l.kind;
    return { kind, id: name, name: now?.title || name, ...(now ? {} : { missing: true as const }) };
  };
  /**
   * propose_recipe and propose_skill in a session with a tab (spec 6, phases 2 and 3): checked as the
   * Library checks a proposal, then into the session's one draft, never «Esperan tu sí». A piece of
   * «Tuya» it names is kept with its fingerprint now: the only one a save of this draft may go over.
   * A session without a tab (null) proposes as before.
   */
  const pieceIntoDraft: PieceIntoDraft = async (sessionId, kind, args) => {
    const summary = d.getSessions()?.view(sessionId)?.summary;
    const b = d.getBuilders();
    if (!summary || !b || !d.getSessions()) return null;
    // A draft's trial runs the draft and proposes nothing.
    if (isTrialSummary(summary)) return { refused: 'This session is a builder trial: it runs the draft and proposes nothing.' };
    if (!hasAutomation(summary) || summary.status !== 'open' || !b.isSupported()) return null;
    const checked = kind === 'recipe' ? await library.checkRecipe(args) : await library.check(args);
    if (typeof checked === 'string') return { error: checked };
    const changingOther = (x: BuilderLink | undefined) => !!x?.piece && x.piece.name !== checked.name;
    const refusal = (x: BuilderLink | undefined) => ({ refused: `This session's form is changing «${x!.piece!.name}»: propose that one with the same name, or ask the user to discard the change first.` });
    if (changingOther(b.draftFor(sessionId))) return refusal(b.draftFor(sessionId));
    // A piece of «Tuya» it names: kept with its fingerprint and what it is there. A recipe is changed
    // as a recipe and a skill as a skill: a proposal never turns one into the other by itself.
    const there = checked.replaces ? await library.editView(checked.name) : null;
    if (there && there.kind !== kind) {
      return { refused: `«${checked.name}» is a ${there.kind} among the skills the user keeps in Battuta: propose its change with propose_${there.kind}.` };
    }
    const offered = there ? { name: checked.name, etag: there.etag, kind: there.kind } : null;
    const { before: _b, replaces: _r, ...rest } = checked;
    const proposal = { id: randomUUID(), kind, draft: rest as PieceDraft, at: Date.now() };
    const first = b.draftFor(sessionId) ?? await b.ensureDraft(sessionId, summary.projectPath, kind);
    const saved = await d.inBuilderQueue(first.key, async () => {
      const draft = b.draftFor(sessionId) ?? await b.ensureDraft(sessionId, summary.projectPath, kind);
      // Read again inside: «Pedir un cambio» may have made it another piece's change meanwhile.
      if (changingOther(draft)) return { draft };
      return b.setPieceProposal(draft.key, proposal, offered);
    });
    if (saved && 'draft' in saved) return refusal(saved.draft);
    if (!saved) return { refused: 'Battuta cannot take the proposal right now.' };
    d.getSessions()!.note(sessionId, { type: 'skill-proposal', id: proposal.id, skill: checked });
    await d.publishAutomation(sessionId);
    return { ok: `The form on the user's screen now has this ${kind}. Nothing is saved: the user saves it with «Guardar». Tell the user in one line what you changed. ${proposalMark(proposal.id)}` };
  };
  /**
   * The «/» menu (spec 6) for a project and an assistant: what Battuta knows (the Library, Claude Code's
   * folders for the assistant that reads them, the assistant's own commands), plus what a live process
   * reports. «Tuya» only if the sessions would get it: the module on and its package not refused.
   */
  const slashMenu = async (projectPath: string, assistant: AssistantId, live: readonly CommandOption[] = []): Promise<CommandOption[]> => {
    const bridge = library.bridgeState();
    return launchCommands(await library.launchPieces(projectPath), d.modules.on('library') && bridge !== 'blocked' && bridge !== 'broken', ASSISTANT_COMMANDS[assistant], live);
  };
  // Recetas: what the screen lists and what a launch checks; sessions start through the manager below.
  const recipes = new Recipes({
    library, forbidden: d.forbidden, uploadDir: join(d.paths.battutaHome, 'attachments', 'new'),
    userDir: library.userDir, kit: () => (d.modules.on('recipes') ? kitDirFor(d.getLang()) : null),
    projects: async () => (await d.projects.list()).filter((p) => p.exists && !p.hidden).map((p) => ({ path: p.path, name: p.name })),
    create: (o) => d.getSessions()!.create(o),
    labels: () => launchLabels(makeT(d.getLang())),
  });
  // propose_session (spec 6): sessions another one proposes, waiting for the user's yes.
  /**
   * The proposals waiting for an answer, on disk: one file for this person's sessions,
   * skills, recipes and tasks, written as any list changes; brought back once the sessions are loaded.
   */
  const sessionProposals = new SessionProposals({ newId: randomUUID, persist: () => proposalFile.write() });
  const proposalFile = new ProposalFile({
    store: new ProposalStore({ file: join(d.paths.battutaHome, 'proposals.json') }),
    lists: { sessions: sessionProposals, library, tasks: d.tasks.proposals },
  });
  // The coordinator's cap (spec 6): messages with those that answer to it without the user.
  const coordinatorCap = new CoordinatorCap(() => d.settings.coordinatorCap ?? DEFAULT_MESSAGES);
  coordinatorCap.onChange(() => d.hub.publish('coordination', coordinatorCap.view()));
  /** The copies for a coordinator, only of the sessions that still answer to it. */
  const copiesFor = (coordinatorId: string) => coordinatorCap.takeCopies(coordinatorId, (answeringId) => d.getSessions()?.view(answeringId)?.summary.parentId === coordinatorId);
  sessionProposals.onChange(() => d.hub.publish('session-proposals', sessionProposals.list()));
  return { library, ownPieces, refreshOwnPieces, creationOfPiece, pieceIntoDraft, slashMenu, recipes, sessionProposals, proposalFile, coordinatorCap, copiesFor };
}
