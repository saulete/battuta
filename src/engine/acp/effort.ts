import type * as Acp from '@agentclientprotocol/sdk';
import type { Effort, EngineEvent } from '../../shared/events.ts';
import { EFFORTS, onScale, translateEffort } from '../../shared/models.ts';
import { currentValue, optionValues } from './translate.ts';

/** What the effort of one session reads and writes of its engine. */
export interface AcpEffortDeps {
  /** The configuration category the descriptor names for the effort; without one, no effort is sent. */
  category: string | undefined;
  /** The level the session was launched with. */
  chosen: Effort | null;
  /** The model it was launched with, said while the agent names none. */
  model: string | undefined;
  /** The agent's options as they are now (each change gives back new ones). */
  options(): Acp.SessionConfigOption[];
  /** Sets the agent's option of that category. */
  set(category: string, value: string): Promise<unknown>;
  say(e: EngineEvent): void;
}

/**
 * The effort of one ACP session (spec 5). The agent offers it, under the category its descriptor
 * names, only for the model chosen now, with that model's own levels. Battuta's last chosen level (at
 * the start, then each change) is applied translated to them, at the start and after each change of
 * model; with none chosen, the model's default (`default`, or the value it had when it was chosen).
 * A descriptor that names no category is an agent that offers no effort: nothing is sent, and the
 * chosen level is said dropped and kept.
 */
export class AcpEffort {
  private readonly d: AcpEffortDeps;
  private chosen: Effort | null;
  private readonly modelDefault = new Map<string, string>();
  private said = '';

  constructor(d: AcpEffortDeps) {
    this.d = d;
    this.chosen = d.chosen;
  }

  /** At the start, with the model set: the chosen level applied; what it gives back, said after init. */
  async start(): Promise<Effort | undefined> {
    this.noteModelDefault();
    return this.apply().catch(() => undefined);
  }

  /**
   * After a change of model: the chosen effort again, translated for the new model's own levels.
   * Failing that, the model has changed all the same: what is in force is said.
   */
  async afterModel(): Promise<void> {
    this.noteModelDefault();
    this.report(await this.apply().catch(() => undefined));
  }

  /** A change of effort, translated to the model's levels; null puts its default back. */
  async choose(effort: Effort | null): Promise<void> {
    this.sayAgain();
    const before = this.chosen;
    this.chosen = effort;
    try {
      this.report(await this.apply());
    } catch (e) {
      // Refused: the level chosen before stays, and what is in force is said.
      this.chosen = before;
      this.report();
      throw e;
    }
  }

  /** The next report is said even when nothing in force moved: an explicit change is always answered. */
  sayAgain(): void {
    this.said = '';
  }

  /** Says the model's levels and the level in force, when they changed. */
  report(dropped?: Effort): void {
    const options = this.d.options();
    const o = this.option();
    // An agent that names no models and offers no effort has nothing to say about it.
    if (!o && !options.some((x) => x.category === 'model')) return;
    const current = this.current();
    const e: EngineEvent = {
      type: 'effort', model: currentValue(options, 'model') ?? this.d.model ?? '',
      levels: o ? onScale(optionValues(o)) : null,
      applied: current && (EFFORTS as readonly string[]).includes(current) ? current as Effort : null,
      ...(dropped ? { dropped } : {}),
    };
    const key = JSON.stringify(e);
    if (key === this.said) return;
    this.said = key;
    this.d.say(e);
  }

  /** Applies the chosen effort to the model chosen now; the level dropped when the model takes none. */
  private async apply(): Promise<Effort | undefined> {
    const category = this.d.category;
    const o = category ? this.option() : undefined;
    if (!category || !o) return this.chosen ?? undefined;
    const values = optionValues(o);
    const target = this.chosen ? translateEffort(this.chosen, values) : null;
    const model = currentValue(this.d.options(), 'model') ?? '';
    const want = target ?? (values.includes('default') ? 'default' : this.modelDefault.get(model) ?? null);
    if (want && values.includes(want) && want !== this.current()) await this.d.set(category, want);
    return this.chosen && !target ? this.chosen : undefined;
  }

  // The model's own value, the first time it is chosen (before Battuta changes it).
  private noteModelDefault(): void {
    const m = currentValue(this.d.options(), 'model');
    const v = this.current();
    if (m && v && !this.modelDefault.has(m)) this.modelDefault.set(m, v);
  }

  private option(): Acp.SessionConfigOption | undefined {
    const c = this.d.category;
    return c ? this.d.options().find((x) => x.category === c) : undefined;
  }

  private current(): string | null {
    return this.d.category ? currentValue(this.d.options(), this.d.category) : null;
  }
}
