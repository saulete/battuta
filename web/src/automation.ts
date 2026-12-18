import { signal, effect } from '@preact/signals';
import { catalog } from './catalog.ts';
import { defaultRoutineMode } from './builder/form-model.ts';
import { api, ApiError } from './api.ts';
import { chats, isBusy, projects } from './sessions.ts';
import { hasAutomation } from '../../src/shared/automation-place.ts';
import { isOn } from './modules.ts';
import { t, go, openSession } from './store.ts';
import { showToast, showToastActions } from './toast.ts';
import { narrowQuery, wideQuery } from './breakpoints.ts';
import { formOf, draftOfAutomation, type BuilderFormPayload } from './builder/routine-builder.ts';
import { appliedMarks, dealtElsewhere } from './builder/draft-rules.ts';
import { resetProposalQuestions } from './builder/proposal-question.ts';
import { refusal } from './builder/refusal.ts';
import { confirmed } from './confirm.ts';
import { launchWithTrust } from './folder-trust.ts';
import { draftsOf, fieldStateOf, nameOf, type SkillFormState } from './components/SkillForm.tsx';
import type { AutomationKind, AutomationView, PieceDraftView, PieceFormView, SessionSummary } from '../../src/shared/api.ts';
import type { RoutineDraftState } from './routine-draft.ts';
import type { Key } from '../../src/shared/i18n/t.ts';

/** The tab of one session, as the page last read it (the `automation` event keeps it fresh). */
export const automationViews = signal<Record<string, AutomationView>>({});
/** The form the tab is editing, per session: the server's draft plus what has been typed. */
export const automationDrafts = signal<Record<string, RoutineDraftState>>({});

/**
 * A recipe's or skill's draft in the tab (spec 6, phases 2 and 3): the Library editor's own form, and
 * what the tab decided about its proposals, as a routine's draft keeps them. Which piece of «Tuya» a
 * save goes over is the server's (the draft's change, or a piece its proposals named): `replaces`
 * only says which of those the applied proposal named.
 */
export interface PieceDraftState {
  form: SkillFormState;
  /** The name was written (or came with the piece): it no longer follows the title. */
  nameTouched?: boolean;
  replaces?: string;
  appliedFrom?: string;
  handled?: string;
  touched?: string[];
  declined?: string[];
}
export const automationPieces = signal<Record<string, PieceDraftState>>({});
/** An empty recipe or skill form. */
export const blankPieceForm = (kind: 'recipe' | 'skill'): SkillFormState => ({ kind, name: '', title: '', description: '', instructions: '', fields: [], needsFiles: false, modelMayUse: false });
/** A form the server holds (sent, kept or loaded from «Tuya»), as the tab edits it. */
export function pieceStateOf(f: PieceFormView | null | undefined, kind: 'recipe' | 'skill'): SkillFormState {
  if (!f) return blankPieceForm(kind);
  return {
    kind: f.piece, name: f.name, title: f.title ?? '', description: f.description, instructions: f.instructions,
    fields: (f.fields ?? []).map(fieldStateOf), needsFiles: !!f.needsFiles, modelMayUse: !!f.modelMayUse,
  };
}
/** The name a draft goes by: a change's (fixed), the one written, or one made from its title. */
export function pieceNameOf(d: PieceDraftState, fixed: string | undefined): string {
  if (fixed) return fixed;
  if (d.nameTouched) return d.form.name;
  return nameOf(d.form.kind === 'recipe' ? d.form.title : d.form.name);
}
/** The form as the server takes it (a message, the kept form, «Guardar», «Probar»). */
export function pieceFormView(d: PieceDraftState, fixed: string | undefined): PieceFormView {
  const f = d.form;
  const title = f.title.trim().replace(/\s+/g, ' ');
  return {
    piece: f.kind, name: pieceNameOf(d, fixed), description: f.description, instructions: f.instructions,
    ...(f.kind === 'recipe' ? { ...(title ? { title } : {}), fields: draftsOf(f.fields), needsFiles: f.needsFiles, modelMayUse: f.modelMayUse } : {}),
  };
}
/** Whether a session's open draft is a recipe's or a skill's (null: a routine's, or none). */
export function pieceKindOf(view: AutomationView | null | undefined): 'recipe' | 'skill' | null {
  const k = view?.draft?.kind;
  return k === 'recipe' || k === 'skill' ? k : null;
}
/**
 * A recipe's or skill's proposal applied, from either panel: its form, `appliedFrom` and `handled`
 * together (one save keeps all three), its name chosen, and nothing touched by hand yet.
 */
export function appliedPieceDraft(p: { id: string; kind: 'recipe' | 'skill'; draft: PieceDraftView }, o: { replaces?: string; declined?: string[] | undefined } = {}): PieceDraftState {
  const r = p.draft.recipe;
  return {
    form: { kind: p.kind, name: p.draft.name, title: r?.title ?? '', description: p.draft.description, instructions: p.draft.instructions, fields: (r?.fields ?? []).map(fieldStateOf), needsFiles: !!r?.needsFiles, modelMayUse: !!r?.modelMayUse },
    nameTouched: true, ...appliedMarks({ declined: o.declined }, p.id), ...(o.replaces ? { replaces: o.replaces } : {}),
  };
}
/** Sets the local recipe or skill form of a session (the panel edits it; a proposal replaces it). */
export function setPieceDraft(id: string, d: PieceDraftState): void {
  automationPieces.value = { ...automationPieces.value, [id]: d };
  keepForm(id, d.form.kind);
}
/** The module each kind of draft follows. */
export const kindModule = (kind: AutomationKind): 'routines' | 'recipes' | 'library' => (kind === 'routine' ? 'routines' : kind === 'recipe' ? 'recipes' : 'library');
/** The kinds of draft this Battuta offers now, by its modules. */
export const kindsOn = (): AutomationKind[] => (['routine', 'recipe', 'skill'] as const).filter((k) => isOn(kindModule(k)));
/** The newest proposal waiting in a draft, of whichever kind. */
export const proposalIdOf = (view: AutomationView | null | undefined): string | undefined => view?.draft?.proposal?.id ?? view?.draft?.pieceProposal?.id;
/** Which of the two panels is in front in the right column (or the tab on a phone). */
export const automationTab = signal<{ sessionId: string; tab: 'session' | 'automate' } | null>(null);
/** The proposal the person has seen in the tab, per session (the number counts any other one). */
export const automationSeen = signal<Record<string, string>>({});
/** The person asked for this session's automation in this visit (the menu, «Proponme», a change). */
export const automationAsked = signal<Record<string, boolean>>({});
/**
 * The person wrote in this session in this visit, and no proposal has come since: the first one
 * that comes opens the tab (U5), the next ones only when asked.
 */
const armed = new Set<string>();
export const armAutomation = (id: string): void => { armed.add(id); };
/** Whether a proposal that just came may open the tab: asked in this visit, or the first after a message. */
export const takeAutomationAsk = (id: string): boolean => {
  const was = armed.delete(id);
  return !!automationAsked.value[id] || was;
};
/**
 * «Proponme» was sent and its turn has not ended yet: the empty tab says «Esperando la propuesta…»
 * from the click, before the server reports the session busy (a resumed process takes a moment).
 */
export const automationProposing = signal<Record<string, boolean>>({});
/** The session's last turn when «Proponme» went out: a later turn that ended frees «Esperando…» (U2). */
export const automationProposingSince: Record<string, number> = {};
/** Notes that «Proponme» went out for this session (with its last turn then), or that the wait is over. */
export const markProposing = (id: string, on = true, lastTurnAt?: number | null): void => {
  if (on) automationProposingSince[id] = lastTurnAt ?? 0;
  else delete automationProposingSince[id];
  automationProposing.value = { ...automationProposing.value, [id]: on };
};
/** A turn sent with the tab's form is running: the form waits, «Crear» and «Descartar» do not. */
export const automationLocked = signal<Record<string, boolean>>({});
/**
 * The session's last turn when each lock was taken: a later turn that ended frees the form, even one
 * never seen running. The server's own time, never compared with this browser's clock.
 */
export const automationLockedAt: Record<string, number> = {};
/**
 * The person's messages already in the chat when each lock was taken: the lock follows the one sent
 * with the form, never an older one (one that failed long ago, or one left on its way by the queue).
 */
export const automationLockedBefore: Record<string, ReadonlySet<string>> = {};
export const lockAutomation = (id: string, lastTurnAt: number | null | undefined): void => {
  automationLockedAt[id] = lastTurnAt ?? 0;
  automationLockedBefore[id] = new Set((chats.value[id] ?? []).filter((x) => x.kind === 'user' && x.origin === 'human').map((x) => x.id));
  automationLocked.value = { ...automationLocked.value, [id]: true };
};
export const unlockAutomation = (id: string): void => {
  delete automationLockedAt[id];
  delete automationLockedBefore[id];
  if (automationLocked.value[id]) automationLocked.value = { ...automationLocked.value, [id]: false };
};
/** Something was created here: the panel and the title take the list again, and scroll to it. */
export const automationCreated = signal<string | null>(null);

/**
 * Whether a session has the «Automatizar» tab: one of the person's (also one that answers to another
 * or coordinates others), never a routine's run, a trial or one from outside. The same rule as
 * the server's (409 `automation-unavailable`); the page hides the tab while none of Rutinas, Recetas
 * and Biblioteca is on.
 */
export function automationAvailable(s: SessionSummary | null | undefined): boolean {
  return kindsOn().length > 0 && hasAutomation(s);
}

/** What «Editar» opens in a session: a routine by its id, a recipe or skill of «Tuya» by its name. */
export type EditTarget =
  | { kind: 'routine'; id: string; name: string }
  | { kind: 'recipe' | 'skill'; name: string; projectPath?: string };

/**
 * «Editar» of a routine, recipe or skill (its detail, or the header of a routine's run), the one door
 * for the three kinds: the session that made it (or one with its change already open), with the form
 * loaded, spending nothing; or, with no session of its own, a new one that waits for the person's
 * first message, also spending nothing. Another draft open there is named before it is replaced, and
 * a folder that needs trust asks first. Refusals become a toast.
 */
export async function editInSession(target: EditTarget): Promise<string | null> {
  const tr = t.value;
  // A piece no session made opens in the project the screen names, else in the one worked in last
  // (the server takes the project the piece was made in first, when it knows it).
  const projectPath = target.kind === 'routine' ? undefined : target.projectPath
    ?? projects.value.filter((p) => p.exists && !p.hidden).sort((a, b) => b.lastActivity - a.lastActivity)[0]?.path;
  const send = (replace: boolean) => launchWithTrust((folderTrust) => {
    const o = { ...(replace ? { replace: true } : {}), ...(folderTrust ? { folderTrust } : {}) };
    return target.kind === 'routine'
      ? api.changeRoutine(target.id, o)
      : api.changePiece(target.name, { ...o, ...(projectPath ? { projectPath } : {}) });
  });
  try {
    let made: Awaited<ReturnType<typeof send>>;
    try { made = await send(false); } catch (e) {
      // A routine whose folder is gone or forbidden: no session opens there and the routine cannot run.
      // Said with what to do, and a way out: a new session where the person picks the project, with
      // «Automatizar» on a routine (the old one stays until the person removes it).
      const out = e instanceof ApiError && e.status === 409 && e.message === 'routine-folder' ? e.body as { reason?: string; path?: string; kind?: string } | null : null;
      if (out) {
        const path = out.path ?? '';
        const body = [tr(out.reason === 'forbidden' ? 'routines.folderOut.forbidden' : 'routines.folderOut.gone', { path }), ...(out.kind === 'script' ? [tr('routines.folderOut.script')] : []), tr('routines.folderOut.what')].join(' ');
        if (await confirmed({ title: tr('routines.folderOut.title'), body, action: tr('routines.folderOut.newElsewhere') })) go('routines', 'new');
        return null;
      }
      const open =e instanceof ApiError && e.status === 409 && e.message === 'draft-open' ? e.body as { mine?: string; theirs?: string } | null : null;
      if (!open) throw e;
      const yes = await confirmed({
        title: tr('builder.automate.replaceTitle'),
        body: tr('builder.automate.changeBody', { mine: open.mine ?? '', theirs: open.theirs ?? target.name }),
        action: tr('builder.automate.replace'),
      });
      if (!yes) return null;
      made = await send(true);
    }
    if (!made) return null;
    const { sessionId } = made;
    // What the form shows is what is edited (or the same change, as it was left): never another draft's.
    const view = await api.automation(sessionId).catch(() => null);
    if (view && !made.continued) takeServerDraft(view);
    else if (view) await loadAutomation(sessionId);
    automationAsked.value = { ...automationAsked.value, [sessionId]: true };
    const from = target.kind === 'routine'
      ? { kind: 'routines' as const, key: `r-${target.id}` }
      : target.kind === 'recipe'
        ? { kind: 'recipes' as const, name: target.name }
        : { kind: 'library' as const, name: target.name };
    // One address, the session with its origin: its canvas shows the element's own (Vista · Editar).
    openSession(sessionId, { from });
    return sessionId;
  } catch (e) {
    showToast(e instanceof ApiError && e.message === 'no-project' ? tr('library.askNoProject') : automateWords(e));
    return null;
  }
}

/**
 * After «Crear» or «Guardar» in the tab, the same for the three kinds: the person stays in the session,
 * and a notice says it was saved, with «Ver la rutina/receta/skill» (optional) and «Deshacer» where it
 * exists.
 */
export function announceSaved(o: { kind: 'routine' | 'recipe' | 'skill'; name: string; change: boolean; view: () => void; undo?: () => Promise<unknown>; undoChange?: boolean }): void {
  const tr = t.value;
  const saved: Key = o.kind === 'routine'
    ? (o.change ? 'routines.editForm.saved' : 'routines.new.created')
    : o.change ? 'recipes.editor.saved' : o.kind === 'recipe' ? 'builder.automate.createdRecipe' : 'builder.automate.createdSkill';
  const viewLabel: Key = o.kind === 'routine' ? 'builder.automate.view' : o.kind === 'recipe' ? 'builder.automate.viewRecipe' : 'builder.automate.viewSkill';
  showToastActions(tr(saved, { name: o.name }), [
    { label: tr(viewLabel), run: o.view },
    // A new one is undone by removing it; a change only where it can be (a conversion of kind, `undoChange`).
    ...(o.undo && (!o.change || o.undoChange) ? [{ label: tr('builder.change.undo'), run: () => void o.undo!() }] : []),
  ]);
}

/**
 * Opens a session on its «Automatizar» tab: in the right panel on a wide window, as its tab below 1100.
 * `replace`: in place of the address in front (no history entry), as the old addresses do.
 */
export function openAutomateTab(sessionId: string, replace = false): void {
  const narrow = typeof matchMedia === 'function' && matchMedia(narrowQuery).matches;
  if (!narrow) automationTab.value = { sessionId, tab: 'automate' };
  if (!replace) { openSession(sessionId, { tab: narrow ? 'automate' : undefined }); return; }
  openSession(sessionId, { tab: narrow ? 'automate' : undefined, replace: true });
}

/**
 * Where a draft's trial is looked at (E7): the session whose draft it runs, on its tab, where its card
 * is. A trial from before piece 3 (only the old mark) opens as itself. From the trial's own address it
 * replaces it, so «atrás» never lands on the trial again.
 */
export function openTrialSession(s: Pick<SessionSummary, 'id' | 'automation'>, replace = false): void {
  if (s.automation?.sessionId) openAutomateTab(s.automation.sessionId, replace);
  else openSession(s.id);
}

/**
 * The local form follows the server's draft: none, none here; a draft loaded anew (a change, or one
 * replaced by another tab: its `savedAt` moved), the server's form; otherwise what is being typed stays.
 */
/**
 * The version of the saved form (`page.at`) each tab's local copy starts from, per session. A save
 * sends it; the server refuses one when another tab or device saved since (409 `page-moved`).
 */
const pageVersions = new Map<string, number | null>();
/** Sessions with a save of the form on its way: their local copy is newer than what the server holds. */
const keepsInFlight = new Set<string>();
/**
 * Bumped when the tab took the server's form in place of its own (another tab saved, or this one's
 * save was refused): the panel decides again about the proposal waiting, on the form it holds now.
 */
export const automationRedecide = signal<Record<string, number>>({});
const redecide = (id: string) => { automationRedecide.value = { ...automationRedecide.value, [id]: (automationRedecide.value[id] ?? 0) + 1 }; };

function followDraft(view: AutomationView, before: AutomationView | undefined, force = false): void {
  const id = view.sessionId;
  const local = automationDrafts.value[id];
  if (!view.draft) {
    // The draft went (saved or discarded): the Automatizar tab stays in front, with «Creado en esta sesión».
    if (before?.draft) automationTab.value = { sessionId: id, tab: 'automate' };
    pageVersions.delete(id);
    if (local && before?.draft) { const { [id]: _gone, ...rest } = automationDrafts.value; automationDrafts.value = rest; }
    if (automationPieces.value[id] && before?.draft) { const { [id]: _gone, ...rest } = automationPieces.value; automationPieces.value = rest; }
    return;
  }
  const reloaded = !!before?.draft && (before.draft.savedAt ?? null) !== (view.draft.savedAt ?? null);
  const serverAt = view.draft.page?.at ?? null;
  // Another tab or device saved the form since this copy was taken, and nothing of this tab waits to
  // be saved: the server's form is the newer one, so the tab takes it (and decides again).
  const moved = pageVersions.has(id) && pageVersions.get(id) !== serverAt && !keepTimers.has(id) && !keepsInFlight.has(id);
  const take = () => { pageVersions.set(id, serverAt); if (moved || force) redecide(id); };
  // A recipe's or skill's draft: its own form, as a routine's follows below. Switched from another
  // kind, the server's form is taken (the local one was of the other kind).
  const piece = pieceKindOf(view);
  if (piece) {
    const mine = automationPieces.value[id];
    const switched = !!before?.draft && pieceKindOf(before) !== piece;
    const page = view.draft.page;
    // The proposal waiting now dealt with in another tab or device: its form and marks are taken here.
    const elsewhere = !!mine && !!view.draft.pagePieceForm && dealtElsewhere(mine, page, view.draft.pieceProposal?.id ?? view.draft.proposal?.id);
    // A save of the tab's form still waiting (its kind changed by hand, say) wins over a view that
    // left before it: the save brings the server to it.
    const pending = keepTimers.has(id) || keepsInFlight.has(id);
    if (mine && !reloaded && !elsewhere && !moved && !force && (pending || (!switched && mine.form.kind === piece))) return;
    if (elsewhere || force) dropKeep(id);
    take();
    const held = view.draft.pagePieceForm ?? view.draft.pieceForm ?? null;
    // A form written by an applied proposal or kept by the tab already has its name chosen.
    const fixed = view.draft.pieceName;
    automationPieces.value = {
      ...automationPieces.value,
      [id]: {
        form: pieceStateOf(held, piece), nameTouched: !!fixed || !!held?.name,
        ...(view.draft.pagePieceForm && page ? {
          ...(page.replaces ? { replaces: page.replaces } : {}), ...(page.handled ? { handled: page.handled } : {}),
          ...(page.appliedFrom ? { appliedFrom: page.appliedFrom } : {}), ...(page.touched?.length ? { touched: page.touched } : {}),
          ...(page.declined?.length ? { declined: page.declined } : {}),
        } : {}),
      },
    };
    return;
  }
  // What the person left in the tab comes first (E2): a reload or another device finds it as it was,
  // with what was applied, touched and declined. A change loaded anew has none (the server drops it).
  const page = view.draft.page;
  // The proposal waiting now dealt with in another tab or device: its form and marks are taken here,
  // and this tab's pending save of its older copy is dropped, so it never writes over that decision.
  const elsewhere = !!local && !!page?.form && dealtElsewhere(local, page, view.draft.proposal?.id ?? view.draft.pieceProposal?.id);
  if (local && !reloaded && !elsewhere && !moved && !force) return;
  if (elsewhere || force) dropKeep(id);
  take();
  if (page?.form) {
    automationDrafts.value = {
      ...automationDrafts.value,
      [id]: {
        ...draftOfAutomation(page.form, page.form.projectPath),
        // The routine the applied proposal replaces comes back with it: a reload goes on changing it.
        ...(page.replaces ? { replaces: page.replaces } : {}),
        ...(page.handled ? { handled: page.handled } : {}),
        ...(page.appliedFrom ? { appliedFrom: page.appliedFrom } : {}),
        ...(page.touched?.length ? { touched: page.touched } : {}),
        ...(page.declined?.length ? { declined: page.declined } : {}),
      },
    };
    return;
  }
  if (view.draft.form) {
    automationDrafts.value = { ...automationDrafts.value, [id]: draftOfAutomation(view.draft.form, view.draft.form.projectPath) };
  } else if (local) {
    // Nothing saved there: this tab's copy goes, and the panel starts from the draft as it is.
    const { [id]: _gone, ...rest } = automationDrafts.value;
    automationDrafts.value = rest;
  }
}

/**
 * This tab's save was refused because another tab or device saved the form since: the draft is read
 * again, its form taken in place of this tab's copy, and the panel decides anew. Said once.
 */
async function reloadAfterMoved(id: string): Promise<void> {
  try {
    const ticket = ++viewTicket;
    const view = await api.automation(id);
    if (!newer(id, ticket)) return;
    appliedTicket.set(id, ticket);
    const before = automationViews.value[id];
    automationViews.value = { ...automationViews.value, [id]: view };
    followDraft(view, before, true);
    showToast(t.value('builder.automate.pageMoved'));
  } catch (e) { console.error('automation: the draft could not be read again:', e); }
}

/** How long the tab waits after the last edit before keeping the form on the server. */
export const KEEP_FORM_MS = 600;
const keepTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** The draft each pending save was edited on: a late one never lands on another draft (the server checks it too). */
const keepBases = new Map<string, { id: string; savedAt: number | null }>();
/** Which form each pending save keeps: a routine's, or a recipe's or skill's. */
const keepKinds = new Map<string, AutomationKind>();
/** Sessions whose next keep turns a recipe's or skill's draft into a routine's, as the person chose. */
const kindSwitches = new Set<string>();
/**
 * A save of the tab's form the server refused (a form that does not fit): the panel shows it as any
 * error of the form, by its fields. Cleared when shown.
 */
export const automationKeepRefused = signal<Record<string, unknown>>({});

/** Each session's keep of its form on its way to the server: «Guardar» and «Probar» wait for it. */
const keepPromises = new Map<string, Promise<void>>();

function sendKeep(id: string, keepalive: boolean): Promise<void> {
  const base = keepBases.get(id);
  const kind = keepKinds.get(id) ?? 'routine';
  keepBases.delete(id);
  keepKinds.delete(id);
  const view = automationViews.value[id];
  // The form of the kind the tab was editing: a recipe's or skill's, or a routine's. Of another kind
  // than the draft's, the server makes the draft that kind (the person switched, the page asked).
  const piece = kind !== 'routine' ? automationPieces.value[id] : undefined;
  const d = kind === 'routine' ? automationDrafts.value[id] : piece;
  const switching = kind === 'routine' && kindSwitches.delete(id);
  if (!d || !base) return Promise.resolve();
  const form = piece ? pieceFormView(piece, pieceKindOf(view) === piece.form.kind ? view?.draft?.pieceName : undefined) : formOf(automationDrafts.value[id]!);
  keepsInFlight.add(id);
  const sent = api.automationKeepForm(id, {
    draft: base,
    // The version this copy was taken from (null: none saved then), never the newest one heard since.
    pageAt: pageVersions.has(id) ? pageVersions.get(id)! : view?.draft?.page?.at ?? null,
    form,
    ...(d.replaces ? { replaces: d.replaces } : {}),
    ...(d.appliedFrom ? { appliedFrom: d.appliedFrom } : {}),
    ...(d.handled ? { handled: d.handled } : {}),
    ...(d.touched?.length ? { touched: d.touched.slice(-20) } : {}),
    ...(d.declined?.length ? { declined: d.declined.slice(-20) } : {}),
    ...(switching ? { switchKind: true as const } : {}),
  }, keepalive).then(({ at }) => {
    keepsInFlight.delete(id);
    // The next save starts from this one.
    pageVersions.set(id, at);
  }, (e: unknown) => {
    keepsInFlight.delete(id);
    // Another tab or device saved the form since: this older copy is not kept; the draft is read again.
    if (e instanceof ApiError && e.message === 'page-moved') { void reloadAfterMoved(id); return; }
    // Another draft by now (a change loaded, a save, a discard) or none: nothing of this one to keep.
    if (e instanceof ApiError && (e.message === 'draft-moved' || e.status === 404 || e.status === 0)) return;
    automationKeepRefused.value = { ...automationKeepRefused.value, [id]: e };
  });
  keepPromises.set(id, sent);
  void sent.finally(() => { if (keepPromises.get(id) === sent) keepPromises.delete(id); });
  return sent;
}

/**
 * The tab's form kept on the server now (what waits goes at once; one on its way is waited for):
 * «Guardar» and «Probar» go after it, so the server knows which proposal the form applied, the only
 * one it saves or tries (it is the authority on that).
 */
export async function keepFormNow(id: string): Promise<void> {
  if (keepTimers.has(id)) {
    clearTimeout(keepTimers.get(id));
    keepTimers.delete(id);
    await sendKeep(id, false);
    return;
  }
  await keepPromises.get(id);
}

/**
 * Keeps the tab's form on the server a moment after the last edit (E2), so a reload, a phone or
 * another tab finds it. Only with a draft open, and only onto the draft it was edited on.
 */
function keepForm(id: string, kind: AutomationKind = 'routine'): void {
  const draft = automationViews.value[id]?.draft;
  if (!draft?.id) return;
  keepBases.set(id, { id: draft.id, savedAt: draft.savedAt ?? null });
  keepKinds.set(id, kind);
  clearTimeout(keepTimers.get(id));
  keepTimers.set(id, setTimeout(() => { keepTimers.delete(id); void sendKeep(id, false); }, KEEP_FORM_MS));
}

/** A save waiting to keep this tab's copy is dropped: the server holds a newer decision. */
function dropKeep(id: string): void {
  clearTimeout(keepTimers.get(id));
  keepTimers.delete(id);
  keepBases.delete(id);
  keepKinds.delete(id);
}

/** The page goes away: what waits to be kept goes now, and may finish after it. */
export function flushAutomationKeep(): void {
  for (const [id, timer] of [...keepTimers]) {
    clearTimeout(timer);
    keepTimers.delete(id);
    void sendKeep(id, true);
  }
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', flushAutomationKeep);

/** Sessions whose tab was already read in this visit: D9 is for arriving, not for what comes later. */
const arrived = new Set<string>();

/** A new visit (another person signs in, a test): nothing armed, nothing arrived. */
export function resetAutomationVisit(): void {
  armed.clear();
  arrived.clear();
  appliedTicket.clear();
  pageVersions.clear();
  keepsInFlight.clear();
  resetProposalQuestions();
}

/**
 * The order of what reaches a session's view: each read takes a ticket when it leaves, each event one
 * when it arrives (events come in order). A read's answer is applied only if nothing newer — a read
 * that left later, or an event — was applied since it left: an older answer never brings back what a
 * newer view closed.
 */
let viewTicket = 0;
const appliedTicket = new Map<string, number>();
const newer = (id: string, ticket: number): boolean => ticket > (appliedTicket.get(id) ?? 0);

/** Reads the tab of one session; keeps the local form unless the server's draft is another one. */
/**
 * An open draft that comes in front on arriving at its session (D9): a form of any kind (sent, or
 * kept by the tab), a proposal of any kind (a routine's, a recipe's or a skill's), a change or a live
 * trial. The one rule for every place that decides it (the first read, the session's screen, its panel).
 */
export function draftInFront(d: NonNullable<AutomationView['draft']>): boolean {
  return !!d.form || !!d.proposal || !!d.page?.form || !!d.pieceForm || !!d.pagePieceForm || !!d.pieceProposal || !!d.pieceName
    || d.trials.some((x) => x.status === 'running' || x.status === 'asked');
}

export async function loadAutomation(id: string): Promise<AutomationView | null> {
  try {
    const ticket = ++viewTicket;
    const view = await api.automation(id);
    // Something newer reached this view while the read was on its way: it stays.
    if (!newer(id, ticket)) return automationViews.value[id] ?? null;
    appliedTicket.set(id, ticket);
    const before = automationViews.value[id];
    automationViews.value = { ...automationViews.value, [id]: view };
    followDraft(view, before);
    // D9 on a wide window, once, when the session is first read: an open draft comes in front, unless
    // the person already chose a tab here. Never again by itself for what arrives later.
    const first = !arrived.has(id);
    arrived.add(id);
    if (first && view.draft && (typeof matchMedia !== 'function' || matchMedia(wideQuery).matches)) {
      const chosen = automationTab.value?.sessionId === id;
      if (!chosen && draftInFront(view.draft)) automationTab.value = { sessionId: id, tab: 'automate' };
    }
    return view;
  } catch { return null; }
}

/** An `automation` event: the new view, and the local form when the server's draft is another one. */
export function applyAutomation(view: AutomationView): void {
  appliedTicket.set(view.sessionId, ++viewTicket);
  const before = automationViews.value[view.sessionId];
  automationViews.value = { ...automationViews.value, [view.sessionId]: view };
  followDraft(view, before);
}

/** Puts the server's form in the tab, whatever was typed: «Pedir un cambio» loaded a routine. */
export function takeServerDraft(view: AutomationView): void {
  appliedTicket.set(view.sessionId, ++viewTicket);
  automationViews.value = { ...automationViews.value, [view.sessionId]: view };
  pageVersions.set(view.sessionId, view.draft?.page?.at ?? null);
  const piece = pieceKindOf(view);
  // «Pedir un cambio» of a recipe or skill loaded the piece: its form, with its fixed name.
  if (piece) { automationPieces.value = { ...automationPieces.value, [view.sessionId]: { form: pieceStateOf(view.draft?.pieceForm, piece), nameTouched: true } }; return; }
  if (view.draft?.form) automationDrafts.value = { ...automationDrafts.value, [view.sessionId]: draftOfAutomation(view.draft.form, view.draft.form.projectPath) };
}

/**
 * The proposals waiting unseen in a session's draft: 1 or 0. From the server (the card's summary,
 * or the tab's view when loaded), so it survives a reload; seen once the tab showed it or applied it.
 */
export function automationUnseenOf(s: Pick<SessionSummary, 'id' | 'automationDraft'>): number {
  const loaded = automationViews.value[s.id];
  const proposal = loaded ? proposalIdOf(loaded) : s.automationDraft?.proposal;
  if (!proposal) return 0;
  return automationSeen.value[s.id] === proposal || automationDrafts.value[s.id]?.appliedFrom === proposal || automationPieces.value[s.id]?.appliedFrom === proposal ? 0 : 1;
}

/** An open draft that holds something, not saved yet: the tab's view when loaded, else the card's summary. */
export function automationUnsavedOf(s: Pick<SessionSummary, 'id' | 'automationDraft'>): boolean {
  const loaded = automationViews.value[s.id];
  if (!loaded) return !!s.automationDraft;
  const d = loaded.draft;
  return !!d && (!!d.form || !!d.proposal || !!d.pieceForm || !!d.pieceProposal || !!d.pieceName || d.trials.length > 0);
}

/** The tab is in front: what it shows counts as seen. */
export function markAutomationSeen(id: string): void {
  const p = proposalIdOf(automationViews.value[id]);
  if (p && automationSeen.value[id] !== p) automationSeen.value = { ...automationSeen.value, [id]: p };
}

/**
 * The form a message carries when the session has a draft open (the server's message route). Never one
 * the server would refuse with the modules as they are now (E8): without Worktrees it runs in the
 * project's folder, and a recipe without Recetas is not attached at all, so the chat is never blocked
 * by the tab; the tab itself says what is missing.
 */
export function automationFormOf(id: string): BuilderFormPayload | PieceFormView | null {
  const view = automationViews.value[id];
  const piece = pieceKindOf(view);
  if (piece) {
    // A recipe's or skill's form, only with its module on (the chat is never blocked by the tab).
    const p = automationPieces.value[id];
    return p && isOn(kindModule(piece)) ? pieceFormView(p, view?.draft?.pieceName) : null;
  }
  const d = automationDrafts.value[id];
  if (!d || !view?.draft) return null;
  if (d.kind === 'recipe' && !isOn('recipes')) return null;
  return formOf(d, { worktree: isOn('worktrees') });
}

/**
 * The permissions a draft starts with are fixed once the models are known (U8): a default that
 * followed the catalog would change by itself when it loads (after «Probar», a reload…). Run when the
 * catalog arrives, for every draft open in the page; the panel does it too when it opens one.
 */
effect(() => {
  if (!catalog.value.models.length) return;
  const drafts = automationDrafts.peek();
  for (const [id, d] of Object.entries(drafts)) {
    // Only a routine's draft: a recipe's or skill's would be turned into a routine's by the keep.
    const view = automationViews.peek()[id];
    if (d.permissionMode || !view?.draft || pieceKindOf(view)) continue;
    setAutomationDraft(id, { ...d, permissionMode: defaultRoutineMode(d.model) });
  }
});

/** Sets the local form of a session (the panel edits it; a proposal replaces it). */
export function setAutomationDraft(id: string, d: RoutineDraftState, o: { switchKind?: true } = {}): void {
  automationDrafts.value = { ...automationDrafts.value, [id]: d };
  // The person turned a recipe's or skill's draft into a routine's: said to the server with the keep,
  // which refuses a routine form on such a draft otherwise.
  if (o.switchKind) kindSwitches.add(id);
  keepForm(id);
}

/**
 * «Proponme qué automatizar», from the tab, the box or the «…»: the fixed text, with the draft's form
 * when one is open. It waits from the click; with a form going now, the form waits for its turn too.
 * Whether it went now or waits its turn; on a refusal, nothing is left waiting and the error is thrown.
 */
export async function sendProposeRequest(s: SessionSummary): Promise<'sent' | 'queued'> {
  const queued = isBusy(s);
  const mode = queued ? 'after' : 'now';
  const form = automationFormOf(s.id);
  automationAsked.value = { ...automationAsked.value, [s.id]: true };
  // Queued, the turn now running is not the one it waits for: only seeing it work and stop frees it.
  markProposing(s.id, true, queued ? Number.MAX_SAFE_INTEGER : s.lastTurnAt);
  if (form && !queued) lockAutomation(s.id, s.lastTurnAt);
  try {
    if (form) await api.sendMessageWithAutomation(s.id, t.value('routine.proposePrompt'), mode, form);
    else if ((await api.sendMessage(s.id, t.value('routine.proposePrompt'), mode))?.notSaved) {
      // In the queue but not on disk: said over the caller's own toast, which shows first.
      setTimeout(() => showToast(t.value('session.queuedNotSaved')), 0);
    }
    return queued ? 'queued' : 'sent';
  } catch (e) {
    markProposing(s.id, false);
    if (form && !queued) unlockAutomation(s.id);
    throw e;
  }
}

/**
 * «Rutina nueva», «Receta nueva», «Skill nueva» (from the tab, the box or the «…»): an empty draft of
 * that kind, nothing spent. One draft per session: an open one of the same kind is followed; one of
 * another kind that holds something is replaced only after the person says yes, naming it. False
 * when the person said no.
 */
export async function newAutomationDraft(s: Pick<SessionSummary, 'id'>, kind: AutomationKind): Promise<boolean> {
  const tr = t.value;
  try {
    await api.automationDraft(s.id, kind);
  } catch (e) {
    const open = e instanceof ApiError && e.status === 409 && e.message === 'draft-open' ? e.body as { mine?: string; kind?: AutomationKind } | null : null;
    if (!open) throw e;
    const yes = await confirmed({
      title: tr('builder.automate.replaceTitle'),
      body: tr('builder.automate.replaceKindBody', { mine: open.mine ?? tr('builder.automate.untitled'), kind: tr(KIND_WORD[kind]) }),
      action: tr('builder.automate.replace'),
    });
    if (!yes) return false;
    await api.automationDiscard(s.id);
    await api.automationDraft(s.id, kind);
  }
  const { [s.id]: _r, ...routinesLeft } = automationDrafts.value;
  const { [s.id]: _p, ...piecesLeft } = automationPieces.value;
  automationDrafts.value = routinesLeft;
  automationPieces.value = piecesLeft;
  await loadAutomation(s.id);
  return true;
}
/** Each kind in a sentence («una receta»). */
export const KIND_WORD: Record<AutomationKind, Key> = { routine: 'builder.automate.kindRoutine', recipe: 'builder.automate.kindRecipe', skill: 'builder.automate.kindSkill' };

/** The tab's refusals, in words: a code the server sends here, or the general «no se pudo». */
const AUTOMATE_CODES: Record<string, Key> = {
  'automation-unavailable': 'builder.automate.unavailable',
  'automation-unread': 'builder.automate.unread',
  module_disabled: 'builder.automate.off',
  'proposal-gone': 'builder.automate.proposalGone',
  'builder-busy': 'builder.routine.locked',
  closed: 'builder.automate.closed',
  'assistant-unavailable': 'session.automateNoAssistant',
  stopping: 'builder.automate.stopping',
};
export function automateWords(e: unknown): string {
  const tr = t.value;
  const code = e instanceof ApiError ? e.message : '';
  if (AUTOMATE_CODES[code]) return tr(AUTOMATE_CODES[code]!);
  if (code === 'forbidden') return tr('projects.forbidden');
  return code ? tr(refusal(code, { fallback: 'builder.automate.failed' })) : tr('builder.automate.failed');
}
