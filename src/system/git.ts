import { resolve } from 'node:path';
import { run } from './exec.ts';
import { gitBinary } from './git-bin.ts';

const git = () => gitBinary();

/** Runs git without a shell; `--` separates paths from options where it matters. Null on failure. */
export async function gitRun(cwd: string, args: string[]): Promise<string | null> {
  const g = await git();
  return g ? run(g, ['-C', cwd, ...args], { timeoutMs: 15_000 }) : null;
}

/**
 * The main checkout a folder belongs to: for a worktree, its repository's; for a plain repo, its
 * top level; null if it is not in git.
 */
export async function mainCheckout(cwd: string): Promise<string | null> {
  const common = await gitRun(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!common) return null;
  // git writes paths with «/» on Windows too: they are made native before anyone compares them.
  const top = common.replace(/[\\/]\.git[\\/]?$/, '');
  if (top !== common) return resolve(top);
  const t = await gitRun(cwd, ['rev-parse', '--show-toplevel']);
  return t ? resolve(t) : null;
}

/** The global commit author (`git config --global user.name/email`), or null if either is missing. */
export async function gitAuthor(env: Record<string, string | undefined> = process.env): Promise<{ name: string; email: string } | null> {
  const g = await gitBinary(env);
  if (!g) return null;
  const [name, email] = await Promise.all([run(g, ['config', '--global', '--get', 'user.name']), run(g, ['config', '--global', '--get', 'user.email'])]);
  return name && email ? { name, email } : null;
}

/** Sets the global commit author (Ajustes › Servidor). Arguments go as a list: no shell. */
export async function setGitAuthor(name: string, email: string): Promise<boolean> {
  const g = await git();
  if (!g) return false;
  return (await run(g, ['config', '--global', 'user.name', name])) !== null && (await run(g, ['config', '--global', 'user.email', email])) !== null;
}
