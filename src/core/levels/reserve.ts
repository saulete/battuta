import type { LevelId } from '../../shared/levels.ts';
import type { AssistantId } from '../../shared/assistants.ts';

export interface ReserveSession {
  assistant: AssistantId;
  level?: LevelId;
  modelRef: string | null;
  modelChain?: string[];
}

export interface TurnReserveDeps {
  /** The session as the register has it: its chain, its model and its level. */
  session: (id: string) => ReserveSession | null;
  /** Takes the next usable entry of the chain and makes it the session's model; null when none. */
  next: (id: string) => Promise<string | null>;
  /** «Reintentar»: the go-on Battuta sends after a failed turn. */
  retry: (id: string) => Promise<void>;
  /** Battuta's own line in the chat. */
  note: (id: string, text: string) => void;
  t: (k: 'levels.reserveRetry' | 'levels.reserveResume' | 'levels.reserveRetryFailed', v: Record<string, string>) => string;
}

/**
 * The model reserve at the middle of a turn (spec 6, phase 2). A turn that failed before completing
 * a tool with effects is retried with the next entry: repeating it is safe. One that already had an
 * effect is not repeated: the session keeps its transcript and goes on with the next entry, either
 * when the person continues it or on its next message. No entry of the same assistant, no retry.
 */
export class TurnReserve {
  private readonly d: TurnReserveDeps;
  constructor(d: TurnReserveDeps) { this.d = d; }

  /** Called once per failed turn by the session manager, never for a denial, a stop or a superseded turn. */
  async failed(id: string, info: { effects: boolean }): Promise<void> {
    const before = this.d.session(id);
    if (!before?.modelChain?.length) return;
    let next: string | null = null;
    try { next = await this.d.next(id); } catch { return; }
    if (!next) return;
    if (!info.effects) {
      this.d.note(id, this.d.t('levels.reserveRetry', { model: next }));
      await this.d.retry(id).catch(() => this.d.note(id, this.d.t('levels.reserveRetryFailed', { model: next })));
      return;
    }
    // It already did something: never the turn again. The next message (or «Reintentar») goes with it.
    this.d.note(id, this.d.t('levels.reserveResume', { model: next }));
  }
}
