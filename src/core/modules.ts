import type { BattutaTool } from '../engine/engine.ts';
import {
  chooseProfile, modulesView, moduleOf, resolveModules, toggleModule,
  type ModulesChoice, type ModulesView, type ProfileId, type ToggleError,
} from '../shared/modules.ts';

export interface ModulesDeps {
  choice: ModulesChoice;
  /** Writes the choice into settings.json (the additive `modules` field). */
  save: (c: ModulesChoice) => Promise<void>;
  /** What changed, after it is saved: the page, the Library's package, the open terminals. */
  onChange?: (view: ModulesView, changed: string[]) => void;
  /** Tests only: modules taken as on although the catalogue hides them (the mail inbox before Settings). */
  forceOn?: string[];
}

/** Battuta's tools that can ask for a new worktree. */
const WHERE_TOOLS = ['propose_routine', 'propose_session'];
const NO_WORKTREES = 'Worktrees are turned off in this Battuta (Ajustes › Avanzado › Módulos y aplicaciones): leave `where` out or use "main"; "worktree" is refused.';

/** Which modules are on now, asked at each request, tool call and session start. */
export class Modules {
  private choice: ModulesChoice;
  private onSet: Set<string>;
  private readonly forceOn: Set<string>;
  private readonly d: ModulesDeps;
  constructor(d: ModulesDeps) {
    this.d = d;
    this.choice = d.choice;
    this.onSet = resolveModules(this.choice);
    this.forceOn = new Set(d.forceOn ?? []);
  }

  on(id: string): boolean { return this.onSet.has(id) || this.forceOn.has(id); }

  view(): ModulesView {
    const v = modulesView(this.choice);
    return this.forceOn.size ? { ...v, on: [...new Set([...v.on, ...this.forceOn])] } : v;
  }

  /** One switch, with what it carries. */
  async set(id: string, on: boolean): Promise<{ view: ModulesView; carried: string[] } | ToggleError> {
    const r = toggleModule(this.choice, id, on);
    if (typeof r === 'string') return r;
    await this.apply(r.choice);
    return { view: this.view(), carried: r.carried };
  }

  /** Starts again from a profile; also the answer to the first-start question. */
  async choose(profile: ProfileId): Promise<ModulesView> {
    await this.apply(chooseProfile(this.choice, profile));
    return this.view();
  }

  private async apply(next: ModulesChoice): Promise<void> {
    const before = this.onSet;
    await this.d.save(next);
    this.choice = next;
    this.onSet = resolveModules(next);
    const changed = [...new Set([...before, ...this.onSet])].filter((x) => before.has(x) !== this.onSet.has(x));
    this.d.onChange?.(this.view(), changed);
  }

  /**
   * The Battuta tools a session gets: none of a module that is off. A session started before it was
   * turned off keeps the tool in its list, but a call is refused, so nothing of it happens.
   */
  tools(list: BattutaTool[]): BattutaTool[] {
    // Worktrees off: the tools that offer `where: "worktree"` say not to use it (the card does not offer it either).
    const noWorktrees = !this.on('worktrees');
    return list.filter((t) => { const m = moduleOf('tools', t.name); return !m || this.on(m); }).map((t0) => {
      const t = noWorktrees && WHERE_TOOLS.includes(t0.name) ? { ...t0, description: `${t0.description} ${NO_WORKTREES}` } : t0;
      const m = moduleOf('tools', t.name);
      if (!m) return t;
      return { ...t, run: async (args, signal, meta) => (this.on(m) ? t.run(args, signal, meta) : { text: `This part of Battuta (${m}) was turned off by the user in Ajustes › Avanzado › Módulos y aplicaciones: do not use ${t.name} now.`, isError: true as const }) };
    });
  }
}
