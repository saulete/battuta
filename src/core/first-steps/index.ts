import type { T } from '../../shared/i18n/t.ts';
import type { ProfileId } from '../../shared/modules.ts';
import { firstStepCatalog } from './catalog.ts';
import { createFirstSteps, type FirstStepsAdd, type FirstStepsAddSlice } from './create.ts';
import { claimPending, markPending } from '../../system/first-steps-marker.ts';

export type { FirstStepId, FirstStepTask } from './catalog.ts';
export type { FirstStepsAdd, FirstStepsAddSlice } from './create.ts';

/** What «Primeros pasos» asks of Ajustes › Módulos: what is on, which profile, and whether it is answered. */
export interface FirstStepsModules {
  on: (id: string) => boolean;
  view: () => { ask: boolean; start: ProfileId };
}

export interface FirstStepsDeps {
  /** This person's data folder: the mark lives there. */
  home: string;
  /** Tareas' two doors; null when this Battuta has no data store. */
  add: FirstStepsAdd | null;
  addSlice: FirstStepsAddSlice | null;
  modules: FirstStepsModules;
  /** Battuta's language at the moment the tasks are written, not when this was made. */
  t: () => T;
  log?: (e: unknown) => void;
}

/**
 * «Primeros pasos»: four tasks left in Mi Espacio the first time, once and never again. The mark is
 * written when Mi Espacio is made, before any task; the tasks wait until the profile is answered,
 * because their words are the profile's. A restart, a second tab or a second process finds the mark
 * and adds nothing. An install that was already there has no mark and gets nothing.
 */
export interface FirstSteps {
  /** Mi Espacio was made (or found) on a new install: leave the mark, and the tasks when they can be. */
  start: (space: string) => Promise<void>;
  /** The profile may be known now (at boot, after «Empezar», after answering it): create the tasks once. */
  settle: () => Promise<void>;
}

export function firstStepsFor(d: FirstStepsDeps): FirstSteps {
  const log = d.log ?? ((e: unknown) => console.error('first steps:', e instanceof Error ? e.message : e));
  /** One at a time: the boot's settle, «Empezar»'s and a second tab's never claim twice. */
  let queue: Promise<unknown> = Promise.resolve();
  const one = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = queue.then(fn);
    queue = next.then(() => {}, () => {});
    return next;
  };
  const settleNow = async (): Promise<void> => {
    if (!d.add || !d.addSlice) return;
    const view = d.modules.view();
    // The words are the profile's: a server asks it after the welcome, so the tasks wait for it.
    if (view.ask) return;
    const list = firstStepCatalog({ profile: view.start, on: (id) => d.modules.on(id), t: d.t() });
    const pending = await claimPending(d.home);
    if (!pending) return;
    await createFirstSteps(d.add, d.addSlice, pending.space, list, log);
  };
  return {
    start: (space) => one(async () => {
      try {
        await markPending(d.home, space);
        await settleNow();
      } catch (e) {
        log(e);
      }
    }),
    settle: () => one(settleNow).catch(log),
  };
}
