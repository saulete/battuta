import { randomUUID } from 'node:crypto';
import { makeT, type Lang } from '../shared/i18n/t.ts';
import { RestartPrep, closeRun, pendingAtRestart, sharedResumeSlots, RESUME_MAX_AGE_MS, RESUME_MAX_PER_PERSON } from '../core/restart-prep.ts';
import { Gate } from '../core/gate.ts';
import { describeWork } from '../system/wait-free.ts';
import { restartRoutes } from '../server/routes/restart.ts';
import type { CloseResumeView, RestartResumedView, SelfUpdateWait } from '../shared/api.ts';
import type { EventHub } from '../server/events.ts';
import type { SessionManager } from '../core/sessions.ts';
import type { Routines } from '../core/routines.ts';
import type { Modules } from '../core/modules.ts';
import type { AppOptions } from '../wiring.ts';
import type { Boot } from './boot.ts';
import type { Door } from './door.ts';
import type { createLibrary } from './library.ts';
import type { createUpdates } from './updates.ts';

export type RestartDeps = Pick<Boot, 'container' | 'principal' | 'ownsRequest' | 'administers'> & Pick<Door, 'canClose'>
  & Pick<Awaited<ReturnType<typeof createLibrary>>, 'library' | 'sessionProposals' | 'proposalFile'> & {
    opts: AppOptions;
    hub: EventHub;
    modules: Modules;
    getLang: () => Lang;
    /** The sessions once made (null before), for the pending proposals' names. */
    getSessionsRef: () => SessionManager | null;
    /** Made after this: read at each call. */
    getSessions: () => SessionManager;
    getRoutines: () => Routines;
    /** What a restart would cut (wiring/updates.ts, made after this): read at each call. */
    whatWorks: () => SelfUpdateWait[];
  };

/**
 * How the page restarts Battuta to apply what waits for a start (a restore, an app installed): the
 * container's server restart, a checkout's relaunch, or null where the person restarts it.
 */
export function restartKindOf(container: boolean, selfUpdate: { view(): { enabled: boolean } }): 'relaunch' | 'server-restart' | null {
  return container ? 'server-restart' : selfUpdate.view().enabled ? 'relaunch' : null;
}

/**
 * The prepared restart and the resume after it (spec 5): the gate that holds new work, «Cerrar
 * Battuta» and its «Retomar», the proposals a restart would lose, what a start resumes by itself,
 * and the routes of all of it. `closeOffer` and `restartResumed` are written only here; the
 * others read them through the getters of the object it returns.
 */
export function createRestart(d: RestartDeps) {
  const { container, principal, ownsRequest, administers, canClose, library, sessionProposals, proposalFile, opts, hub, modules } = d;
  const { getLang, getSessionsRef, getSessions, getRoutines, whatWorks } = d;
  // Nothing new starts while held before a deploy or draining on SIGTERM. What it
  // checks (whatWorks, sessions) is read only when asked, after everything is wired.
  const gate = new Gate({
    whatWorks: () => whatWorks(),
    onReopen: () => { getSessions().reopened(); void getRoutines().tick(); },
    onChange: (gateState) => hub.publish('settings', { gate: gateState }),
    onWaiting: (list) => { if (list.length) console.log(describeWork(makeT(getLang()), list).map((l) => `  ${l}`).join('\n')); },
  });
  /** What the last start resumed by itself (spec 5), until the person has seen it. */
  let restartResumed: RestartResumedView | null = null;
  /** After «Cerrar Battuta»: when the close whose «Retomar» this start offers happened. */
  let closeOffer: number | null = null;
  /**
   * What that offer says now: read from the sessions each time, so one followed by hand, closed or
   * archived meanwhile is not counted; nothing past 12 h, nor once another restart replaced that close.
   */
  const closeResumeView = (): CloseResumeView | null => {
    if (closeOffer === null || Date.now() - closeOffer > RESUME_MAX_AGE_MS) return null;
    const c = getSessions().afterClose(RESUME_MAX_PER_PERSON);
    if (!c || c.at !== closeOffer || !c.ids.length) return null;
    return { at: c.at, sessions: c.ids.map((id) => ({ id, name: getSessions().view(id)?.summary.name ?? id })) };
  };
  let closeResumeSaid = '';
  /** Tells the pages when what the offer says changed (only then: summaries come often). */
  const publishCloseResume = () => {
    const v = closeResumeView();
    const key = JSON.stringify(v);
    if (key === closeResumeSaid) return;
    closeResumeSaid = key;
    hub.publish('close-resume', v);
  };
  /**
   * The proposals waiting for an answer that a restart would lose: none while proposals.json
   * is written; all of them while it cannot be. The same list for the page and the sessions.
   */
  const pendingNow = () => (!proposalFile.dirty ? [] : pendingAtRestart({
    sessions: sessionProposals.list(), skills: library.proposals(),
    library: modules.on('library'), recipes: modules.on('recipes'),
    sessionName: (id) => getSessionsRef()?.view(id)?.summary.name ?? null,
  }));
  // The prepared restart (spec 5): every restart asked from the page goes through it.
  const restartPrep = new RestartPrep({
    whatWorks: () => whatWorks(),
    setClosed: (closed) => gate.setPreparing(closed),
    begin: (id, o) => getSessions().prepareForRestart(id, o),
    // Another restart or close going ahead replaces a close still waiting for «Retomar»: its sessions
    // keep their «Seguir» card.
    goes: async (id, kind) => {
      if (closeOffer !== null) { closeOffer = null; hub.publish('close-resume', null); }
      await getSessions().restartGoes(id, kind);
    },
    cancelled: (id) => getSessions().cancelRestart(id),
    follow: (id) => getSessions().followRestart(id),
    adopted: (id) => getSessions().restartAdopted(id),
    nameOf: (id) => getSessions().view(id)?.summary.name ?? getRoutines().view().routines.find((r) => r.id === id)?.name ?? null,
    pending: () => pendingNow(),
    publish: (v) => hub.publish('restart-prep', v),
    newId: randomUUID,
    // On a server nobody may be looking: at the end of the wait it goes on; on the desktop it asks first.
    askAtDeadline: !container,
  });
  /** At start, once the sessions are loaded and Remote Control is back on. */
  const resumeAtStart = (): void => {
    // After «Cerrar Battuta» nothing goes on by itself: with the autostart Battuta opens at login,
    // and nobody may be there yet. The page offers «Retomar» the first time the person looks (12 h at most).
    const closed = getSessions().afterClose(RESUME_MAX_PER_PERSON);
    if (closed && closed.ids.length && Date.now() - closed.at <= RESUME_MAX_AGE_MS) closeOffer = closed.at;
    // A prepared restart (spec 5): the sessions it stopped go on by themselves, paced, if it is recent.
    // Each person is told once, the next time they look: «Battuta se reinició y retomó N sesiones».
    // An older close resumes nothing here either: its marks are cleared, the cards stay.
    if (closeOffer === null) void getSessions().resumeAfterRestart({ maxAgeMs: RESUME_MAX_AGE_MS, max: RESUME_MAX_PER_PERSON, slots: sharedResumeSlots, owner: principal.id })
      .then(({ resumed }) => {
        if (!resumed.length) return;
        restartResumed = { at: Date.now(), sessions: resumed.map((id) => ({ id, name: getSessions().view(id)?.summary.name ?? id })) };
        hub.publish('restart-resumed', restartResumed);
      })
      .catch((e: unknown) => console.error('restart: resuming:', e));
  };
  type Updates = Pick<Awaited<ReturnType<typeof createUpdates>>, 'selfUpdate' | 'releaseUpdate'>;
  /** The routes of the restart and the close, with the updates (made after this). */
  const routes = ({ selfUpdate, releaseUpdate }: Updates) => restartRoutes({
    prep: restartPrep,
    seenResumed: () => { restartResumed = null; hub.publish('restart-resumed', null); },
    canClose,
    // «Retomar» (or «Dejarlas») after a close: once; past 12 h it resumes nothing, the cards stay.
    // Not while a restart is being prepared: what it resumed would only be told to stop again.
    afterClose: async (resume) => {
      if (!closeResumeView() || restartPrep.view().phase !== 'idle') return false;
      closeOffer = null;
      hub.publish('close-resume', null);
      const o = { max: RESUME_MAX_PER_PERSON, slots: sharedResumeSlots, owner: principal.id };
      if (resume) void getSessions().resumeAfterRestart({ ...o, maxAgeMs: RESUME_MAX_AGE_MS }).catch((e: unknown) => console.error('close: resuming:', e));
      else await getSessions().resumeAfterRestart({ ...o, maxAgeMs: -1 });
      return true;
    },
    runFor: (kind) => {
      // An update that waits for Battuta to be free (spec 6): it restarts with «Reiniciar ya», or
      // by itself if it found Battuta free first.
      // The app's update to a published version: the same wait, then its switch.
      if (kind === 'update' && releaseUpdate.view().enabled) {
        if (releaseUpdate.view().phase !== 'waiting') return null;
        return async () => { if (!(await releaseUpdate.restartNow()) && releaseUpdate.view().phase === 'idle') throw new Error('release: not waiting'); };
      }
      if (kind === 'update' && !container) {
        if (selfUpdate.view().phase !== 'waiting') return null;
        return async () => { if (!(await selfUpdate.restartNow()) && selfUpdate.view().phase === 'idle') throw new Error('update: not waiting'); };
      }
      // Refused before telling anyone to stop: a relaunch that could not go (off, an update under way).
      if (kind === 'relaunch' && !container) {
        const v = selfUpdate.view();
        if (!v.enabled || v.phase !== 'idle') return null;
        return async () => { const a = await selfUpdate.relaunch(true); if (a !== 'ok') throw new Error(`relaunch: ${a}`); };
      }
      if (kind === 'server-restart' && container) return () => (opts.onRestart ?? opts.onShutdown)?.();
      // «Cerrar Battuta»: the orderly stop, exit 0 (the autostart does not start it again). A
      // moment later, so the answer and the «restarting» event reach the page first.
      // Not in the middle of an update (applying, or waiting to apply when Battuta is free): it
      // would stop halfway or start again behind the close. Refused before telling anyone to stop.
      // Never a close under an update under way, of either kind (the app's switch included).
      if (kind === 'close') return closeRun({ container, updatePhase: selfUpdate.view().phase !== 'idle' ? selfUpdate.view().phase : releaseUpdate.view().phase, shutdown: () => opts.onShutdown?.() });
      return null;
    },
    // One person's Battuta: with a multi-user extension, only its own person may let a line go.
    ownsRequest,
    administers,
  });
  return {
    gate, restartPrep, pendingNow, closeResumeView, publishCloseResume, resumeAtStart, restartRoutes: routes,
    get closeOffer() { return closeOffer; }, get restartResumed() { return restartResumed; },
  };
}
