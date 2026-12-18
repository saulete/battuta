import { HttpError } from '../../server/http.ts';
import { ModuleDisabled } from '../../server/routes/modules.ts';
import { PieceForm, pieceKey, type BuilderLink, type Builders } from '../../core/builders.ts';
import { projectId } from '../../core/projects.ts';
import { firstReadyAssistant } from '../../shared/assistants.ts';
import { validSkillName } from '../../shared/skill-format.ts';
import { makeT, type Lang } from '../../shared/i18n/t.ts';
import type { LibraryView, RecipesView, RoutinesView } from '../../shared/api.ts';
import type { PieceChangeInput, PieceSaveInput } from '../../server/routes/automations.ts';
import type { EventHub } from '../../server/events.ts';
import type { Routines } from '../../core/routines.ts';
import type { SessionManager } from '../../core/sessions.ts';
import type { StartSettings } from '../settings.ts';
import type { createProjects } from '../projects.ts';
import type { createLibrary } from '../library.ts';
import type { createTrust } from '../trust.ts';
import type { createDeliverables } from '../deliverables.ts';
import type { createAutomation } from './index.ts';
import type { createAutomationView } from './view.ts';
import type { RoutineChangeDeps } from './change.ts';

export type PiecesDeps =
  Pick<StartSettings, 'modules'>
  & Pick<Awaited<ReturnType<typeof createProjects>>, 'projects'>
  & Pick<Awaited<ReturnType<typeof createLibrary>>, 'library' | 'recipes' | 'refreshOwnPieces'>
  & Pick<Awaited<ReturnType<typeof createTrust>>, 'trustGate'>
  & Pick<ReturnType<typeof createDeliverables>, 'asSessionError'>
  & Pick<ReturnType<typeof createAutomation>, 'letTrialGo'>
  & Pick<ReturnType<typeof createAutomationView>, 'inBuilderQueue' | 'publishAutomation' | 'appliedProposalOf' | 'draftHolds' | 'draftName' | 'formHash'>
  & Pick<RoutineChangeDeps, 'readiness'>
  & {
    builders: Builders;
    routines: Routines;
    sessions: SessionManager;
    hub: EventHub;
    getLang: () => Lang;
    /** The routines' view as an event sends it (what the person may see of it). */
    routinesForEvent: (v: RoutinesView) => RoutinesView;
  };

/**
 * A recipe's or skill's draft in the «Automatizar» tab (spec 6, phases 2 and 3): «Guardar» through
 * the Library, «Editar» of a piece of «Tuya», and which session is editing a routine or a piece (4B).
 * The two views' hooks (`withRoutineEditing`, `publishEditingViews`) are handed back for createApp to
 * set.
 */
export function createPieces(d: PiecesDeps) {
  const {
    builders, modules, routines, sessions, hub, projects, getLang, readiness, routinesForEvent, library, recipes, refreshOwnPieces,
    trustGate, asSessionError, letTrialGo, inBuilderQueue, publishAutomation, appliedProposalOf, draftHolds, draftName, formHash,
  } = d;
  /** What a Library save answers, as HTTP: a piece removed meanwhile is `gone`, never made again. */
  const PIECE_SAVE_STATUS: Record<string, number> = { exists: 409, changed: 409, gone: 409, linked: 409, 'form-unsupported': 409 };
  /**
   * «Guardar» of a recipe or skill draft (spec 6, phases 2 and 3): through the Library's own save,
   * with its checks and the copy of the old version. What it goes over comes from the server only:
   * the change this draft holds («Pedir un cambio») or a piece its proposals offered, each with the
   * fingerprint the server took then. Anything else is a new piece, which never goes over one there.
   */
  const automationSavePiece = async (sessionId: string, input: PieceSaveInput): Promise<{ kind: 'recipe' | 'skill'; id: string; name: string; etag?: string }> => {
    const key = builders.draftFor(sessionId)?.key;
    if (!key) throw new HttpError(404, 'not-found');
    return inBuilderQueue(key, async () => {
      const draft = builders.draftFor(sessionId);
      if (!draft) throw new HttpError(404, 'not-found');
      const f = input.form;
      // The proposal the form applied, as a routine's is taken: also after a newer one came; never a declined one.
      const used = input.proposalId !== undefined ? appliedProposalOf(draft.pieceProposal, draft.page?.appliedPiece, draft.page, input.proposalId) : undefined;
      // A piece of «Tuya» is saved as the kind its draft has. Turning a recipe into a skill (or back) is
      // the person's switch of the kind in the tab, kept first (switchKind keeps the change's piece); a
      // save that names the other kind without it, or a proposal of the other kind, is refused.
      const same = draft.kind === f.piece;
      let target: { name: string; etag: string } | undefined;
      if (draft.piece && !same && (f.name === draft.piece.name || input.replaces === draft.piece.name)) throw new HttpError(409, 'kind-fixed');
      // A conversion (saved as another kind than the piece was when the change loaded it) only when the
      // save says so, after the page asked: never by a form that merely carries the other kind.
      if (draft.piece) {
        const was = draft.piece.kind ?? (await library.editView(draft.piece.name).catch(() => null))?.kind;
        if (was && was !== f.piece && input.convert !== true) throw new HttpError(409, 'kind-fixed');
      }
      if (same && draft.piece) {
        // A change keeps its name: another name would be another piece, never this one renamed.
        if (f.name !== draft.piece.name) throw new HttpError(409, 'name-fixed');
        if (input.replaces !== undefined && input.replaces !== draft.piece.name) throw new HttpError(409, 'unknown-piece');
        target = draft.piece;
      } else if (input.replaces !== undefined) {
        // With the applied proposal named, it alone says what is replaced.
        if (used && input.replaces !== used.draft.name) throw new HttpError(409, 'proposal-gone');
        const offer = (draft.piecesOffered ?? []).find((x) => x.name === input.replaces);
        if (!offer) throw new HttpError(409, 'unknown-piece');
        if (offer.kind !== f.piece) throw new HttpError(409, 'kind-fixed');
        if (f.name !== offer.name) throw new HttpError(409, 'name-fixed');
        target = offer;
      }
      const r = await library.saveFromPage({
        mode: target ? 'change' : 'new', kind: f.piece, name: f.name, description: f.description, instructions: f.instructions,
        ...(target ? { etag: target.etag } : {}),
        ...(f.piece === 'recipe' ? { ...(f.title !== undefined ? { title: f.title } : {}), fields: f.fields ?? [], needsFiles: f.needsFiles === true, modelMayUse: f.modelMayUse === true } : {}),
      });
      if (typeof r === 'string') {
        // Over a piece that is no longer there: said as such; the save never made a new one instead.
        const code = r === 'not-found' ? 'gone' : r;
        throw new HttpError(PIECE_SAVE_STATUS[code] ?? 400, code);
      }
      // «Tuya» is written: what follows only keeps the session's list; a failure there is logged,
      // never a second save.
      try {
        await refreshOwnPieces();
        const ckey = pieceKey(r.name);
        if (builders.get(ckey)) await builders.patch(ckey, { kind: f.piece, sessionId, unsaved: undefined });
        else await builders.put({ key: ckey, kind: f.piece, sessionId, projectPath: draft.projectPath, createdAt: Date.now(), messages: 0, trials: [] });
        for (const trial of draft.trials) await letTrialGo(trial).catch((e: unknown) => console.error('automation: a trial of the saved piece was not let go:', e));
        await builders.remove(draft.key);
      } catch (e) {
        console.error('automation: the piece was saved but the session did not keep it in its list:', e);
      }
      await publishAutomation(sessionId);
      // The fingerprint this save wrote, from the save itself: «Deshacer» of a conversion goes back only
      // over exactly this, never over a later save.
      return { kind: f.piece, id: r.name, name: r.name, ...(r.etag ? { etag: r.etag } : {}) };
    });
  };

  /** The form a piece of «Tuya» shows in the tab, to start a change from it. */
  const pieceFormFromEdit = (v: NonNullable<Awaited<ReturnType<typeof library.editView>>>) => PieceForm.parse({
    piece: v.kind, name: v.name, description: v.description, instructions: v.instructions,
    ...(v.recipe ? { ...(v.recipe.title ? { title: v.recipe.title } : {}), fields: v.recipe.fields, needsFiles: v.recipe.needsFiles, modelMayUse: v.recipe.modelMayUse } : {}),
  });
  /** The session a piece's change would reuse: the one that made it, or one where its change is already open. */
  const pieceChangeSessionOf = (name: string): string | undefined => {
    const made = builders.get(pieceKey(name));
    const changing = builders.all().find((l) => l.sessionId && l.key.startsWith('d-') && l.piece?.name === name);
    return (made?.sessionId && sessions.view(made.sessionId) ? made.sessionId : undefined)
      ?? (changing?.sessionId && sessions.view(changing.sessionId) ? changing.sessionId : undefined);
  };
  /** A piece of «Tuya» that «Pedir un cambio» can open, with its module on; 404 for any other name. */
  const changeablePiece = async (name: string) => {
    if (!modules.on('library')) throw new ModuleDisabled('library');
    if (!validSkillName(name)) throw new HttpError(404, 'not-found');
    // A link, a kit recipe or one that is not there: nothing to change through Battuta.
    const v = await library.editView(name);
    if (!v) throw new HttpError(404, 'not-found');
    if (v.kind === 'recipe' && !modules.on('recipes')) throw new ModuleDisabled('recipes');
    return v;
  };
  /**
   * The session with an open draft of this routine (its `saved` names it), if that session is open:
   * its change is being made there, so a save by hand waits (4B). Null: none.
   */
  const routineEditing = (id: string): { sessionId: string } | null => {
    for (const l of builders.all()) {
      if (!l.key.startsWith('d-') || !l.sessionId) continue;
      const saved = l.saved as { id?: unknown } | undefined;
      const page = l.page as { replaces?: unknown } | undefined;
      const proposal = l.proposal as { draft?: { replaces?: unknown } } | undefined;
      const names = saved?.id === id || page?.replaces === id || proposal?.draft?.replaces === id;
      if (!names) continue;
      const s = sessions.view(l.sessionId);
      if (s?.summary.status === 'open') return { sessionId: l.sessionId };
    }
    return null;
  };
  /** The same for a recipe or a skill of «Tuya», by its name: its piece, its page or its proposal. */
  const pieceEditing = (name: string): { sessionId: string } | null => {
    for (const l of builders.all()) {
      if (l.kind === 'routine' || !l.key.startsWith('d-') || !l.sessionId) continue;
      const names = l.piece?.name === name
        || (l.form as { name?: unknown } | undefined)?.name === name
        || (l.page?.form as { name?: unknown } | undefined)?.name === name
        || l.pieceProposal?.draft.name === name;
      if (!names) continue;
      const s = sessions.view(l.sessionId);
      if (s?.summary.status === 'open') return { sessionId: l.sessionId };
    }
    return null;
  };
  const withRoutineEditing = (v: RoutinesView): RoutinesView => ({ ...v, routines: v.routines.map((r) => ({ ...r, editing: routineEditing(r.id) })) });
  /** A library layer's pieces, each saying which session is editing it (4B). Only «Tuya» is editable. */
  const libraryViewWithEditing = async (): Promise<LibraryView> => {
    const v = await library.view();
    return { ...v, layers: v.layers.map((l) => ({ ...l, pieces: l.pieces.map((p) => ({ ...p, editing: l.kind === 'library' ? pieceEditing(p.name) : null })) })) };
  };
  /** Recetas, each saying which session is editing it (4B). Only «Tuya» is editable. */
  const recipesViewWithEditing = async (): Promise<RecipesView> => {
    const v = await recipes.list();
    return { ...v, recipes: v.recipes.map((r) => ({ ...r, editing: r.layerKind === 'library' ? pieceEditing(r.name) : null })) };
  };
  const publishEditingViews = (): void => {
    hub.publish('routines', routinesForEvent(routines.view()));
    hub.publish('library', {});
  };
  /**
   * «Editar» of a recipe or skill (spec 6, phases 2 and 3), as a routine's: the session that made it,
   * with the piece's form in its draft and the fingerprint it was loaded with; or a new session that
   * waits for the person's first message (nothing spent) in the project of the session that made it,
   * or the one the page says.
   * Another draft open there is never replaced unasked (409 `draft-open`); `reload` loads the piece
   * again after it was saved from elsewhere.
   */
  const automationPieceChange = async (name: string, o: PieceChangeInput): Promise<{ sessionId: string; continued?: true }> => {
    if (!builders.isSupported()) throw new HttpError(409, 'automation-unread');
    await changeablePiece(name);
    // One «Editar» of this piece at a time (two tabs, two people, a double click): never two sessions.
    return inBuilderQueue(`edit:${pieceKey(name)}`, () => automationPieceChangeOnce(name, o));
  };
  const automationPieceChangeOnce = async (name: string, o: PieceChangeInput): Promise<{ sessionId: string; continued?: true }> => {
    const v = await changeablePiece(name);
    if (v.problems?.length) throw new HttpError(409, 'form-unsupported');
    const kind = v.kind;
    const form = pieceFormFromEdit(v);
    const tr = makeT(getLang());
    const prompt = tr(kind === 'recipe' ? 'library.automateChangeRecipe' : 'library.automateChangeSkill', { name });
    const reuse = pieceChangeSessionOf(name);
    const refuseOpen = (d: BuilderLink | undefined) => {
      if (d && d.piece?.name !== name && draftHolds(d) && !o.replace) {
        throw new HttpError(409, 'draft-open', { mine: draftName(d) || tr('builder.automate.untitled'), theirs: name });
      }
    };
    let sessionId = reuse;
    if (reuse) refuseOpen(builders.draftFor(reuse));
    let projectPath = reuse ? sessions.view(reuse)!.summary.projectPath : '';
    if (!sessionId) {
      // A project Battuta knows: the one the piece was made in, else the one the page says.
      const known = async (path: string | undefined) => {
        if (!path) return null;
        const p = await projects.find(projectId(path));
        return p?.exists ? p.path : null;
      };
      const where = (await known(builders.get(pieceKey(name))?.projectPath)) ?? (await known(o.projectPath));
      if (!where) throw new HttpError(400, 'no-project');
      projectPath = where;
      // A new session that waits for the person's first message: nothing starts and nothing is spent.
      await trustGate(where, firstReadyAssistant(readiness().ready), o.folderTrust);
      sessionId = await sessions.createWaiting({ cwd: where, permissionMode: 'default', name: tr('library.automateChangeName', { name }) }).catch(asSessionError);
    }
    const sid = sessionId;
    const key = builders.draftFor(sid)?.key ?? (await builders.ensureDraft(sid, projectPath, kind)).key;
    let same = false;
    await inBuilderQueue(key, async () => {
      // Read again inside: a message, a proposal or a discard may have changed it while this waited.
      const cur = builders.draftFor(sid) ?? await builders.ensureDraft(sid, projectPath, kind);
      same = cur.piece?.name === name;
      if (same && !o.reload) return;
      refuseOpen(cur);
      for (const trial of cur.trials) await letTrialGo(trial).catch((e: unknown) => console.error('automation: a trial of the replaced draft was not let go:', e));
      // The name and fingerprint in `piece` are what tell a save of this draft to go over this piece.
      await builders.patch(cur.key, {
        kind, form, piece: { name, etag: v.etag, loaded: formHash(form), kind }, savedAt: Date.now(),
        proposal: undefined, pieceProposal: undefined, saved: undefined, trials: [],
        page: undefined, replacesOffered: undefined, piecesOffered: undefined,
        // The session has not seen the form: the person's next message carries it whole.
        formUnsent: true,
      });
    });
    // The chat gets the row of what is being changed, without spending a turn (kept across a restart
    // while the session waits for its first message).
    if (!same) sessions.noteChangeRow(sid, prompt);
    await publishAutomation(sid);
    return { sessionId: sid, ...(same && !o.reload ? { continued: true as const } : {}) };
  };
  return { automationSavePiece, routineEditing, libraryViewWithEditing, recipesViewWithEditing, automationPieceChange, withRoutineEditing, publishEditingViews };
}
