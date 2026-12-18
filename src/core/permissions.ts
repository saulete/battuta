import { isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../system/store.ts';
import type { ToolCallView } from '../shared/events.ts';
import { KNOWN_ASSISTANTS } from '../shared/assistants.ts';
import { argsRuleOf, sameCommandShape } from '../shared/command-rule.ts';
import { opencodeReadsInside } from '../system/opencode-reads.ts';
import { SessionReads } from './session-reads.ts';

/**
 * Collapses runs of spaces and tabs so "git  status" and "git status" are the same command. Line
 * breaks are not touched: in a shell they separate commands.
 */
export const normalizeCommand = (c: string) => c.replace(/[ \t]+/g, ' ').trim();

/** Claude Code's rule for one shell line, exact; none for several lines (each one a command). */
export function shellRule(command: string): string | null {
  const cmd = normalizeCommand(command);
  return cmd && !/[\r\n]/.test(cmd) ? `Bash(${cmd})` : null;
}

/** A command given as a list, as the shell line a session would type: a word that is not plain is quoted, so a rule sees what a shell would run. */
export const shellLine = (argv: readonly string[]): string =>
  argv.map((x) => (/^[\w@%+=:,./-]+$/.test(x) ? x : `'${x.replace(/'/g, "'\\''")}'`)).join(' ');

/** Bash inputs a rule may cover: anything else (dangerouslyDisableSandbox…) never matches a rule. */
const PLAIN_BASH_KEYS = new Set(['command', 'description', 'timeout', 'run_in_background']);

/**
 * The rule «Permitir siempre» would save for this call (spec 6), or null when there is none.
 * Exact on purpose: a rule only ever matches itself, so a compound command never rides on a
 * harmless one. File tools get no rule (the card offers «Aceptar ediciones» instead).
 */
export function ruleFor(toolName: string, input: Record<string, unknown>): string | null {
  if (toolName === 'Bash') {
    if (Object.keys(input).some((k) => !PLAIN_BASH_KEYS.has(k))) return null;
    return typeof input.command === 'string' ? shellRule(input.command) : null;
  }
  if (toolName === 'WebFetch') {
    try { return `WebFetch(domain:${new URL(String(input.url)).hostname.toLowerCase()})`; } catch { return null; }
  }
  if (toolName === 'WebSearch') return 'WebSearch';
  if (toolName.startsWith('mcp__')) return toolName;
  return null;
}

/** The fields of an ACP command a rule may cover; anything else (an environment…) never matches a rule. */
const PLAIN_ACP_KEYS = new Set(['command', 'workdir', 'cwd', 'description', 'timeout']);

/**
 * The rule «Permitir siempre» would save for an ACP assistant's call, or null. Only a command,
 * exact as with Claude Code, and only run in the session's own folder: a rule says nothing of the
 * folder, so a command run anywhere else asks every time. Written `Shell(…)`, never `Bash(…)`: a
 * Battuta that reads it as Claude Code's (one without assistants) finds nothing it matches.
 */
export function acpRuleFor(view: Pick<ToolCallView, 'kind' | 'detail'>, input: Record<string, unknown>, cwd: string): string | null {
  if (view.kind !== 'execute' || Object.keys(input).some((k) => !PLAIN_ACP_KEYS.has(k))) return null;
  // The folder the card shows too: an earlier update may have said it and this request not.
  for (const dir of [input.workdir, input.cwd, view.detail?.workdir]) {
    if (dir === undefined) continue;
    if (typeof dir !== 'string' || !isAbsolute(dir) || resolve(dir) !== resolve(cwd)) return null;
  }
  const cmd = typeof input.command === 'string' ? normalizeCommand(input.command) : '';
  return cmd && !/[\r\n]/.test(cmd) ? `Shell(${cmd})` : null;
}

/**
 * A rule, with the assistant it is for (absent: Claude Code's, as every rule before there were other assistants). Fields this
 * Battuta does not know are kept as they came, so a later Battuta's rule survives a save here.
 * `match: 'args'` is the rule «with other arguments»: the rule text is still the exact one, so an
 * older Battuta applies it to that command and to nothing else.
 */
const RuleSchema = z.looseObject({ id: z.string(), projectPath: z.string(), rule: z.string(), createdAt: z.number(), assistant: z.string().optional(), match: z.literal('args').optional() });
export type PermissionRule = z.infer<typeof RuleSchema>;
const FileSchema = z.looseObject({ version: z.literal(1), rules: z.array(RuleSchema) });
const CLAUDE = 'claude-code';
const assistantOf = (r: PermissionRule) => r.assistant ?? CLAUDE;
/** A rule for an assistant this Battuta does not know: kept in the file, never applied nor shown. */
const known = (r: PermissionRule) => (KNOWN_ASSISTANTS as readonly string[]).includes(assistantOf(r));

/** Battuta's own rules in permissions.json: per project, only for Battuta sessions, never Claude Code's settings. */
export class PermissionRules {
  private rules: PermissionRule[] = [];
  /** Rules of assistants this Battuta does not know, written back as they came. */
  private kept: PermissionRule[] = [];
  private readonly file: string;
  private readonly forbidden: readonly string[];
  private readonly reads: SessionReads;
  private saving: Promise<void> = Promise.resolve();

  constructor(home: string, forbidden: readonly string[] = []) {
    this.file = join(home, 'permissions.json');
    this.forbidden = forbidden;
    this.reads = new SessionReads(home);
  }

  async load(): Promise<void> {
    const all = (await readJson(this.file, FileSchema, () => ({ version: 1 as const, rules: [] }))).rules;
    this.rules = all.filter(known);
    this.kept = all.filter((r) => !known(r));
    await this.reads.load();
  }

  list(): PermissionRule[] {
    return [...this.rules];
  }

  /** Claude Code's rules for this call. */
  allows(projectPath: string, toolName: string, input: Record<string, unknown>): boolean {
    const rule = ruleFor(toolName, input);
    if (!rule) return false;
    if (this.has(projectPath, rule, CLAUDE)) return true;
    return this.hasArgsForRule(projectPath, rule, CLAUDE);
  }

  /** Any assistant's call, by the rule its engine would save: exact, or with the same options. */
  hasArgsForRule(projectPath: string, rule: string, assistant: string): boolean {
    const shape = argsRuleOf(rule);
    if (!shape) return false;
    return this.rules.some((r) => {
      if (r.projectPath !== projectPath || r.match !== 'args' || assistantOf(r) !== assistant) return false;
      const saved = argsRuleOf(r.rule);
      return saved !== null && sameCommandShape(saved, shape);
    });
  }

  /** Whether this exact rule is saved for this project and this assistant. */
  has(projectPath: string, rule: string, assistant: string = CLAUDE): boolean {
    return this.rules.some((r) => r.projectPath === projectPath && r.rule === rule && r.match === undefined && assistantOf(r) === assistant);
  }

  /** Whether this exact rule may be saved with other arguments (not a compound, a deletion or an interpreter). */
  argsPossible(rule: string): boolean {
    return argsRuleOf(rule) !== null;
  }

  async add(projectPath: string, rule: string, assistant: string = CLAUDE): Promise<PermissionRule> {
    // Only for an assistant this Battuta knows: another would be set aside at the next start.
    if (!(KNOWN_ASSISTANTS as readonly string[]).includes(assistant)) throw new Error(`no rules for an unknown assistant: ${assistant}`);
    return this.push({ projectPath, rule, assistant });
  }

  /** The rule «with other arguments», kept apart from the exact one it was born from. */
  async addArgs(projectPath: string, rule: string, assistant: string = CLAUDE): Promise<PermissionRule> {
    if (!argsRuleOf(rule)) throw new Error(`no rule with other arguments for: ${rule}`);
    // The approved command stays whole, options included: a variant may only change its loose arguments.
    return this.push({ projectPath, rule, assistant, match: 'args' });
  }

  private async push(r: { projectPath: string; rule: string; assistant: string; match?: 'args' }): Promise<PermissionRule> {
    const existing = this.rules.find((x) => x.projectPath === r.projectPath && x.rule === r.rule && x.match === r.match && assistantOf(x) === r.assistant);
    if (existing) return existing;
    // Claude Code's are written as before: an older Battuta reads them the same.
    const added: PermissionRule = { id: randomUUID(), projectPath: r.projectPath, rule: r.rule, createdAt: Date.now(), ...(r.match ? { match: r.match } : {}), ...(r.assistant !== CLAUDE ? { assistant: r.assistant } : {}) };
    this.rules.push(added);
    await this.save();
    return added;
  }

  /** This session's switch «read and search without asking inside this folder». */
  readsOn(id: string): boolean {
    return this.reads.has(id);
  }

  async setReads(id: string, on: boolean): Promise<void> {
    await this.reads.set(id, on);
  }

  /** After a complete load of the sessions: the switches of sessions the manager no longer has go. */
  async pruneReads(live: Iterable<string>): Promise<void> {
    await this.reads.prune(live);
  }

  /**
   * Whether a read or a search of this session passes with that switch on: the same check as
   * OpenCode's (real path, never a link out, a secret-looking name or a forbidden place). Claude
   * Code's tool names and the file field are translated here, once.
   */
  readsInside(id: string, cwd: string, toolName: string, input: Record<string, unknown>): Promise<boolean> {
    if (!this.reads.has(id)) return Promise.resolve(false);
    const name = toolName.toLowerCase();
    if (name !== 'read' && name !== 'grep' && name !== 'glob') return Promise.resolve(false);
    return opencodeReadsInside({ cwd, skills: null, forbidden: this.forbidden })(name, input);
  }

  /** Attributes a rule to the session that answered it (spec 6, phase 3): who it and revoking it. */
  async attribute(id: string, by: { id: string; name: string }): Promise<PermissionRule | null> {
    const r = this.rules.find((x) => x.id === id);
    if (!r) return null;
    (r as PermissionRule & { by?: { id: string; name: string } }).by = by;
    await this.save();
    return r;
  }

  /** Removed rules, kept for Deshacer: only these can come back (the page cannot invent a rule). */
  private removed = new Map<string, PermissionRule>();

  async remove(id: string): Promise<PermissionRule | null> {
    const r = this.rules.find((x) => x.id === id) ?? null;
    if (!r) return null;
    this.rules = this.rules.filter((x) => x.id !== id);
    this.removed.set(id, r);
    await this.save();
    return r;
  }

  async restore(id: string): Promise<boolean> {
    const r = this.removed.get(id);
    if (!r) return false;
    this.removed.delete(id);
    if (!this.rules.some((x) => x.id === r.id)) this.rules.push(r);
    await this.save();
    return true;
  }

  flush(): Promise<void> {
    return Promise.all([this.saving, this.reads.flush()]).then(() => undefined);
  }

  private save(): Promise<void> {
    const data = { version: 1, rules: [...this.rules, ...this.kept] };
    this.saving = this.saving.then(() => writeJsonAtomic(this.file, data)).catch((e: unknown) => console.error('permissions.json:', e));
    return this.saving;
  }
}
