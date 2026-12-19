import { execFile } from 'node:child_process';
import { access, constants, realpath } from 'node:fs/promises';
import { delimiter, extname, join } from 'node:path';

function pathCandidates(name: string, env: Record<string, string | undefined>): string[] {
  const dirs = (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').filter(Boolean) : [''];
  // A name that already ends in one of them (`node.exe`) is found as it is, as Windows finds it.
  const own = process.platform === 'win32' && exts.some((e) => e.toLowerCase() === extname(name).toLowerCase()) ? [''] : [];
  return dirs.flatMap((dir) => [...own, ...exts].map((ext) => join(dir, name + ext.toLowerCase())));
}

const runnable = (p: string) => access(p, process.platform === 'win32' ? constants.F_OK : constants.X_OK).then(() => true, () => false);

/** Whether a program at an absolute path can be run (on Windows, that it exists). */
export async function runnableAt(path: string): Promise<boolean> { return runnable(path); }

/** Finds an executable on PATH (with PATHEXT on Windows). */
export async function which(name: string, env: Record<string, string | undefined> = process.env): Promise<string | null> {
  for (const p of pathCandidates(name, env)) if (await runnable(p)) return p;
  return null;
}

/**
 * Every copy of an executable on PATH, in PATH order: a folder listed twice, or a symlink to a copy
 * already found, counts once (by its real file), so each install is asked its version only once.
 */
export async function whichAll(name: string, env: Record<string, string | undefined> = process.env): Promise<string[]> {
  const candidates = pathCandidates(name, env);
  const reals = await Promise.all(candidates.map(async (p) => (await runnable(p)) ? realpath(p).catch(() => p) : null));
  const out: string[] = [];
  const seen = new Set<string>();
  reals.forEach((real, i) => {
    if (real === null) return;
    const key = process.platform === 'win32' ? real.toLowerCase() : real;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(candidates[i]!);
  });
  return out;
}

/**
 * Which keys go where (spec 4):
 * - Battuta's own (`BATTUTA_SECRET_<NAME>`, `BATTUTA_SECRETS_KEY` and `BATTUTA_SECRETS_KEY_OLD`) reach
 *   nothing it starts (isBattutaSecret): not a session, a routine script, the terminal or a tool.
 * - The system tools Battuta runs on its own (git, gh, npm, ps, lsof, apt-get…) also lose the
 *   assistants' and providers' keys set in the environment (CREDENTIAL_VARS, withoutSecrets).
 * - The assistants' sessions get childEnv (claude-cli.ts): without Battuta's keys and without what a
 *   parent Claude Code or IDE leaks (`ANTHROPIC*`, `CLAUDE*`…).
 * - Routine scripts and the terminal get personEnv (claude-cli.ts): the person's own code and shell,
 *   so the person's environment, `OPENAI_API_KEY` and `ANTHROPIC_API_KEY` included, without Battuta's keys.
 * Any case, as Windows ignores it.
 */
export const isBattutaSecret = (name: string): boolean => {
  const n = name.toUpperCase();
  return n.startsWith('BATTUTA_SECRET_') || n === 'BATTUTA_SECRETS_KEY' || n === 'BATTUTA_SECRETS_KEY_OLD';
};
export const CREDENTIAL_VARS: ReadonlySet<string> = new Set([
  'BATTUTA_SECRETS_KEY', 'BATTUTA_SECRETS_KEY_OLD',
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN',
  'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY',
  'DEEPSEEK_API_KEY', 'MOONSHOT_API_KEY', 'ZAI_API_KEY', 'ZHIPU_API_KEY', 'OLLAMA_API_KEY', 'MISTRAL_API_KEY',
  'GROQ_API_KEY', 'XAI_API_KEY', 'ANTHROPIC_FOUNDRY_API_KEY', 'AWS_BEARER_TOKEN_BEDROCK', 'AZURE_OPENAI_API_KEY',
]);
/** Battuta's keys and the assistants' and providers' keys: what a system tool never receives. */
export const isSecretVar = (name: string): boolean => isBattutaSecret(name) || CREDENTIAL_VARS.has(name.toUpperCase());

/**
 * A copy of `env` without Battuta's keys and the assistants' and providers' keys (spec 2), for
 * the system tools Battuta runs on its own: git, gh, npm, «Abrir», ps, lsof, apt-get… A git hook or an
 * npm script in a repo a session wrote would otherwise read them. Sessions get childEnv, routine
 * scripts and the terminal personEnv (claude-cli.ts); the helpers that start Battuta again keep everything.
 */
export function withoutSecrets(env: Record<string, string | undefined> = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && !isSecretVar(k)) out[k] = v;
  return out;
}

/** What a program wrote, and how it ended; a program that could not run has a code and no number. */
export interface RunResult {
  code: number | null;
  stdout: string;
  /** `ENOENT`, `ETXTBSY`, a signal name… when the process did not end with a number. */
  error?: string;
}

/**
 * Runs a program and keeps its stdout, even when it exits with an error. Some CLIs (Claude Code's
 * `auth status`) print the useful JSON and exit 1: dropping stdout there would turn a clear
 * «logged out» into an unknown state.
 */
export function runFull(file: string, args: string[], opts: { timeoutMs?: number; cwd?: string; env?: NodeJS.ProcessEnv; shell?: boolean } = {}): Promise<RunResult> {
  const isCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(file);
  return new Promise((resolve) => {
    execFile(file, args, {
      timeout: opts.timeoutMs ?? 10_000, cwd: opts.cwd, windowsHide: true, shell: opts.shell ?? isCmd,
      env: opts.env ?? withoutSecrets(), maxBuffer: 1024 * 1024,
    }, (err, stdout) => {
      const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? (err as { code: number }).code : null) : 0;
      const error = err && typeof (err as { code?: unknown }).code === 'string' ? String((err as { code: string }).code) : undefined;
      resolve({ code, stdout: stdout.toString(), ...(error ? { error } : {}) });
    });
  });
}

/** Runs a program without a shell and returns its trimmed stdout, or null on any failure. */
export async function run(file: string, args: string[], opts: { timeoutMs?: number; cwd?: string; env?: NodeJS.ProcessEnv } = {}): Promise<string | null> {
  const r = await runFull(file, args, { ...opts, env: opts.env ?? withoutSecrets() });
  return r.code === 0 ? r.stdout.trim() : null;
}
