/**
 * The box's draft goes to the server a moment after the last key (spec 6). Before an action that
 * takes the session away or reads its box on the server («Llevar a la terminal», «Devolver al
 * IDE», Cerrar, Archivar, Borrar), `flush` sends what is pending now and waits for it;
 * it says whether the server has it, so the action does not run over a text that did not get there.
 * Once a session is deleted or let go, `drop` forgets what is pending, so a late save does not
 * bring the draft back (doubled when it is adopted again). No DOM here: the timers come in.
 */
/** How long after the last key the draft goes to the server, unless `delayMs` says otherwise. */
export const DRAFT_DELAY_MS = 500;

export interface DraftSaverDeps {
  save: (id: string, text: string) => Promise<unknown>;
  /** The server has the text: the page's copy of the drafts follows. */
  onSaved?: (id: string, text: string) => void;
  setTimer: (f: () => void, ms: number) => unknown;
  clearTimer: (t: unknown) => void;
  delayMs?: number;
}

export interface DraftSaver {
  /** Saves `text` for `id` after the delay; a newer call replaces it. `onSaved` runs once the server has it. */
  later(id: string, text: string, onSaved?: (text: string) => void): void;
  /**
   * Sends what is pending for `id` now (also a text whose save failed) and waits for it and for
   * any save on its way. True if the server has the last text; false if it could not be saved.
   */
  flush(id: string): Promise<boolean>;
  /** Forgets what is pending for `id`, without sending it. */
  drop(id: string): void;
}

interface Pending { text: string; timer: unknown; onSaved: ((text: string) => void) | undefined }

export function draftSaver(d: DraftSaverDeps): DraftSaver {
  const pending = new Map<string, Pending>();
  /** The last save sent for each session, still on its way: true once the server has it. */
  const inFlight = new Map<string, Promise<boolean>>();

  const send = (id: string): Promise<boolean> => {
    const p = pending.get(id);
    if (!p) return inFlight.get(id) ?? Promise.resolve(true);
    pending.delete(id);
    d.clearTimer(p.timer);
    // One after the other: an older text never lands after a newer one.
    const before = inFlight.get(id) ?? Promise.resolve(true);
    const go = before.then(() => d.save(id, p.text)).then(
      () => { p.onSaved?.(p.text); d.onSaved?.(id, p.text); return true; },
      () => {
        // Kept, without a timer, so the next flush tries it again (unless something newer came).
        if (!pending.has(id)) pending.set(id, { ...p, timer: undefined });
        return false;
      },
    );
    inFlight.set(id, go);
    void go.then(() => { if (inFlight.get(id) === go) inFlight.delete(id); });
    return go;
  };

  return {
    later(id, text, onSaved) {
      const was = pending.get(id);
      if (was) d.clearTimer(was.timer);
      pending.set(id, { text, onSaved, timer: d.setTimer(() => void send(id), d.delayMs ?? DRAFT_DELAY_MS) });
    },
    async flush(id) {
      // What is on its way first: if it fails, it is pending again and goes in the next send.
      await (inFlight.get(id) ?? Promise.resolve(true));
      return send(id);
    },
    drop(id) {
      const p = pending.get(id);
      if (!p) return;
      d.clearTimer(p.timer);
      pending.delete(id);
    },
  };
}
