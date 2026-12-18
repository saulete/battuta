import type { AssistantSettings } from '../core/assistant-settings.ts';
import type { SessionManager } from '../core/sessions.ts';
import type { AssistantBinary } from '../system/assistant-binary.ts';

/** What OpenCode's switch in Ajustes uses (spec 5). */
export interface OpencodeSwitchDeps {
  /** Its program, where it may be; null: not here. */
  binary: Pick<AssistantBinary, 'status' | 'ensure' | 'cancel'> | null;
  settings: Pick<AssistantSettings, 'setOpencodeOn' | 'setOpencodeWithFreeModels'>;
  sessions: Pick<SessionManager, 'assistantOff' | 'assistantBackOn'>;
  /** Every open tab hears it. */
  changed: () => void;
  /** Its free models' names, once its program is there. */
  refreshFreeList: () => Promise<void>;
}

/** The assistant this switch turns on and off. */
const ID = 'opencode';

/** OpenCode's switch: turning it on (its program downloaded first if needed) and off. */
export function opencodeSwitch(d: OpencodeSwitchDeps) {
  /**
   * Each turning on or off is a new generation: a download that ends keeps «on» only if no other
   * choice came after the one that started it (on, off and on again in a row: the last one wins).
   */
  let gen = 0;
  /**
   * Turns OpenCode on for this person: kept only once its program is there and checked, downloaded
   * first if needed (202 then; the page follows the program's state). A download that fails leaves it off.
   */
  const turnOn = async (o: { withFreeModels?: boolean } = {}): Promise<number> => {
    const bin = d.binary!;
    const mine = ++gen;
    const keep = async () => {
      if (mine !== gen) return;
      // With its free models («Probar sin cuenta ni clave»): both in one write, only now that
      // the program is checked, so a download that fails or stops never leaves them on alone.
      if (o.withFreeModels) await d.settings.setOpencodeWithFreeModels();
      else await d.settings.setOpencodeOn(true);
      // What waited in its sessions' queues while it was off goes now.
      d.sessions.assistantBackOn(ID);
      d.changed();
      void d.refreshFreeList();
    };
    if (bin.status().state === 'ready') { await keep(); return 200; }
    void bin.ensure().then(keep, () => { if (mine === gen) d.changed(); });
    return 202;
  };
  /** Turns it off: a download under way stops; its sessions let their process go (after the turn when one runs). */
  const turnOff = async (): Promise<void> => {
    gen++;
    // Whatever it is doing (also a download just asked for): it stops.
    d.binary?.cancel();
    await d.settings.setOpencodeOn(false);
    await d.sessions.assistantOff(ID);
    d.changed();
  };
  return { turnOn, turnOff };
}
