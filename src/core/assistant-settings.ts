import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../system/store.ts';
import type { ClaudeCodeView, FreeModelsView, OpencodeView, TryOpencodeView } from '../shared/api.ts';
import type { AssistantId } from '../shared/assistants.ts';

export type { ClaudeCodeView, FreeModelsView, OpencodeView, TryOpencodeView };

/**
 * Each person's choices about assistants other than Claude Code, in their own data folder:
 * whether OpenCode is on for them (stage 5; absent when never chosen, which is off) and whether its
 * free models are. Its own file, so a version that does not know it leaves it alone.
 */
const FileSchema = z.looseObject({
  version: z.literal(1),
  opencode: z.looseObject({ freeModels: z.boolean().default(false), on: z.boolean().optional() }).default({ freeModels: false }),
  // Claude Code turned off by this person; absent when never chosen, which is on.
  claudeCode: z.looseObject({ on: z.boolean().optional() }).optional(),
});
type File = z.infer<typeof FileSchema>;

export class AssistantSettings {
  private data: File = { version: 1, opencode: { freeModels: false } };
  private readonly file: string;

  constructor(file: string) { this.file = file; }

  async load(): Promise<void> {
    this.data = await readJson(this.file, FileSchema, () => ({ version: 1 as const, opencode: { freeModels: false } }));
  }

  get freeModels(): boolean { return this.data.opencode.freeModels; }

  /** Claude Code as this person chose it: on unless turned off. */
  get claudeCodeChosen(): boolean { return this.data.claudeCode?.on !== false; }

  /** Written first, then known, as OpenCode's. */
  async setClaudeCodeOn(on: boolean): Promise<void> {
    const next = { ...this.data, claudeCode: { ...this.data.claudeCode, on } };
    await writeJsonAtomic(this.file, next);
    this.data = next;
  }

  /** OpenCode turned on by this person; off when never chosen. */
  get opencodeOn(): boolean { return this.data.opencode.on === true; }

  /** Written first, then known: «on» is never said before it is kept. */
  async setOpencodeOn(on: boolean): Promise<void> {
    const next = { ...this.data, opencode: { ...this.data.opencode, on } };
    await writeJsonAtomic(this.file, next);
    this.data = next;
  }

  /** «Probar sin cuenta ni clave»: OpenCode and its free models on in one write, never one without the other. */
  async setOpencodeWithFreeModels(): Promise<void> {
    const next = { ...this.data, opencode: { ...this.data.opencode, on: true, freeModels: true } };
    await writeJsonAtomic(this.file, next);
    this.data = next;
  }

  async setFreeModels(on: boolean): Promise<void> {
    this.data = { ...this.data, opencode: { ...this.data.opencode, freeModels: on } };
    await writeJsonAtomic(this.file, this.data);
  }
}

/**
 * Whether OpenCode's free models are on for this person. They send what is written, and the
 * files the session reads, to outside providers through OpenCode's own service: off unless the person
 * turns them on. On a server, only when whoever runs it allows them with
 * BATTUTA_OPENCODE_FREE_MODELS=allow, and then each person for themselves. A machine that already
 * turns them off with OpenCode's own variable keeps them off: Battuta never turns them on over it.
 */
export function freeModelsView(o: { server: boolean; env: Record<string, string | undefined>; chosen: boolean }): FreeModelsView {
  const machineOff = /^(1|true)$/i.test(o.env.OPENCODE_DISABLE_FREE_MODELS ?? '');
  const why: FreeModelsView['why'] = machineOff ? 'machine' : o.server && o.env.BATTUTA_OPENCODE_FREE_MODELS !== 'allow' ? 'server' : 'allowed';
  const allowed = why === 'allowed';
  return { on: allowed && o.chosen, allowed, why };
}

/**
 * Whether OpenCode is on for this person: their own choice, where it may be made. On a
 * desktop, always; on a server, only when whoever runs it allows it with BATTUTA_OPENCODE=allow (its
 * program, its processes and the disk are theirs), and then each person for themselves; never on a
 * system its release has no program for.
 */
export function opencodeView(o: { server: boolean; env: Record<string, string | undefined>; supported: boolean; chosen: boolean }): OpencodeView {
  const why: OpencodeView['why'] = !o.supported ? 'unsupported' : o.server && o.env.BATTUTA_OPENCODE !== 'allow' ? 'server' : 'allowed';
  const allowed = why === 'allowed';
  return { on: allowed && o.chosen, allowed, why };
}

/**
 * Whether this person may try Battuta without an account or a key: OpenCode with its free models,
 * so both must be allowed here. The reason is the first thing that stops it.
 */
export function tryOpencodeView(o: { opencode: OpencodeView; freeModels: FreeModelsView }): TryOpencodeView {
  if (!o.opencode.allowed) return { allowed: false, why: o.opencode.why === 'allowed' ? 'server' : o.opencode.why };
  if (!o.freeModels.allowed) return { allowed: false, why: o.freeModels.why === 'allowed' ? 'server' : o.freeModels.why };
  return { allowed: true, why: 'allowed' };
}

/** What OpenCode's process gets for it: the variable that hides them, unless they are on. */
export function freeModelsEnv(v: FreeModelsView): Record<string, string> {
  return v.on ? {} : { OPENCODE_DISABLE_FREE_MODELS: '1' };
}

/**
 * Claude Code for this person: their choice, but on while no other assistant is (a server that
 * took OpenCode away from someone who had turned Claude Code off): nobody is left without one, and the
 * choice is kept for when the other comes back (`forced`).
 */
export function claudeCodeView(o: { chosen: boolean; opencodeOn: boolean }): ClaudeCodeView {
  const forced = !o.chosen && !o.opencodeOn;
  return { on: o.chosen || forced, chosen: o.chosen, forced };
}

/**
 * Why `assistant` cannot be turned off now: it is the last one on, or the one that would be left
 * cannot answer yet (no program, no free models nor provider). Never turned off in silence.
 */
export function turnOffProblem(assistant: AssistantId, o: { claudeOn: boolean; opencodeOn: boolean; opencodeReady: boolean }): 'last-assistant' | 'other-not-ready' | null {
  if (assistant === 'opencode') return o.claudeOn ? null : 'last-assistant';
  if (!o.opencodeOn) return 'last-assistant';
  return o.opencodeReady ? null : 'other-not-ready';
}
