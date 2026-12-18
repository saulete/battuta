#!/usr/bin/env node
/**
 * Deploys a commit of Battuta to Railway only when the Battuta running there is free:
 *
 *   node scripts/deploy-railway.ts --project <id> [--service battuta] [--environment production]
 *     [--commit origin/main] [--message "<what it brings>"] [--timeout 2h] [--quiet-for 30s]
 *     [--hold 30m] [--identity <ssh key>] [--dry-run]
 *
 * 1. A clean worktree of the commit, in the system's temporary folder (never the checkout in use).
 * 2. Inside the container, `battuta wait-free --hold`: waits until nothing works there (the rule of
 *    «Reiniciar ahora») and then lets nothing new start, so the deploy cuts nothing. Its exit code
 *    may not come back through `railway ssh`: it only counts with its `BATTUTA-HELD` line.
 * 3. `railway up --ci` from that worktree (it follows the build, then exits).
 * Whatever does not end in a deploy (the wait, a failed build, Ctrl+C while waiting) releases the
 * hold, and the worktree always goes. Ctrl+C during `railway up` does not: the build may go on. The project's id comes from the arguments or BATTUTA_RAILWAY_PROJECT, never
 * from this file; also BATTUTA_RAILWAY_SERVICE, BATTUTA_RAILWAY_ENVIRONMENT, BATTUTA_RAILWAY_IDENTITY.
 * The general setup and the same idea on any platform: docs/guide.md, «En un servidor» › «Actualizar sin
 * cortar trabajo».
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDuration, saysHeld } from '../src/system/wait-free.ts';

export interface DeployPlan {
  project: string;
  service: string;
  environment: string;
  commit: string;
  message: string | null;
  identity: string | null;
  timeout: string;
  quietFor: string;
  hold: string;
  dryRun: boolean;
}

/** The plan from the arguments and the environment, or what is wrong with them. */
export function parseArgs(argv: string[], env: Record<string, string | undefined>): DeployPlan | { error: string } {
  const value = (name: string): string | undefined => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  const known = new Set(['--project', '--service', '--environment', '--commit', '--message', '--identity', '--timeout', '--quiet-for', '--hold']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--dry-run') continue;
    if (!known.has(a)) return { error: `unknown argument: ${a}` };
    if (argv[i + 1] === undefined || argv[i + 1]!.startsWith('--')) return { error: `${a} needs a value` };
    i++;
  }
  const project = value('--project') ?? env.BATTUTA_RAILWAY_PROJECT;
  if (!project) return { error: 'the Railway project id is missing: --project <id> or BATTUTA_RAILWAY_PROJECT' };
  const plan: DeployPlan = {
    project,
    service: value('--service') ?? env.BATTUTA_RAILWAY_SERVICE ?? 'battuta',
    environment: value('--environment') ?? env.BATTUTA_RAILWAY_ENVIRONMENT ?? 'production',
    commit: value('--commit') ?? 'origin/main',
    message: value('--message') ?? null,
    identity: value('--identity') ?? env.BATTUTA_RAILWAY_IDENTITY ?? null,
    timeout: value('--timeout') ?? '2h',
    quietFor: value('--quiet-for') ?? '30s',
    hold: value('--hold') ?? '30m',
    dryRun: argv.includes('--dry-run'),
  };
  for (const [name, v] of [['--timeout', plan.timeout], ['--quiet-for', plan.quietFor]] as const) {
    if (parseDuration(v) === null) return { error: `${name}: a duration such as 90s, 10m or 2h` };
  }
  // The hold is what keeps the deploy from cutting anything: never without one.
  if (!parseDuration(plan.hold)) return { error: '--hold: a duration such as 30m, more than 0' };
  return plan;
}

const target = (p: DeployPlan) => ['-p', p.project, '-s', p.service, '-e', p.environment];

/** `railway ssh … -- node /app/src/main.ts <args>`: Battuta's CLI inside the container. */
export function inContainer(p: DeployPlan, args: string[]): string[] {
  return ['railway', 'ssh', ...target(p), ...(p.identity ? ['-i', p.identity] : []), '--', 'node', '/app/src/main.ts', ...args];
}

export const waitCommand = (p: DeployPlan) => inContainer(p, ['wait-free', '--timeout', p.timeout, '--quiet-for', p.quietFor, '--hold', p.hold]);
export const releaseCommand = (p: DeployPlan) => inContainer(p, ['wait-free', '--release']);
export const upCommand = (p: DeployPlan, sha: string) => ['railway', 'up', '--ci', ...target(p), '-m', p.message ?? `main ${sha.slice(0, 7)}`];

/** What the deploy needs from the outside: tests pass a fake one. */
export interface DeployIo {
  /** The commit's full sha (fetching first for `origin/…`). */
  resolve(commit: string): string;
  /** A clean worktree of that commit; its folder. */
  addWorktree(sha: string): string;
  removeWorktree(dir: string): void;
  /** Runs a command, its output shown; resolves with its exit code and what it printed. */
  run(cmd: string[], cwd: string): Promise<{ code: number; stdout: string }>;
  /** Calls `fn` on Ctrl+C or SIGTERM; returns the way to stop listening. */
  onInterrupt(fn: () => void): () => void;
  log(line: string): void;
}

/** 130: stopped with Ctrl+C or SIGTERM, as a shell says. */
export const INTERRUPTED = 130;

export async function deploy(plan: DeployPlan, io: DeployIo): Promise<number> {
  const sha = io.resolve(plan.commit);
  const dir = io.addWorktree(sha);
  let interrupted = false;
  // A signal stops the command under way (it gets it too); what follows below then releases.
  const off = io.onInterrupt(() => { interrupted = true; });
  let deployed = false;
  let upStarted = false;
  try {
    io.log(`Deploying ${sha.slice(0, 7)} once Battuta is free…`);
    const waited = await io.run(waitCommand(plan), dir);
    if (interrupted) return INTERRUPTED;
    // The exit code alone may be lost on the way back through `railway ssh`: the line must be there.
    if (waited.code !== 0 || (!plan.dryRun && !saysHeld(waited.stdout))) {
      io.log(waited.code === 124 ? 'Battuta is still busy: not deployed.' : 'Could not wait for Battuta: not deployed.');
      return waited.code || 1;
    }
    upStarted = true;
    const up = await io.run(upCommand(plan, sha), dir);
    if (interrupted) {
      // The upload may be done: the build and the deploy go on at Railway without this script, and
      // the restart must still find Battuta held. The hold stays; it ends by itself.
      for (const line of [
        `Stopped while railway up ran: the build and the deploy may go on at Railway. Battuta stays held until the hold ends (${plan.hold}).`,
        `To look: the service's panel at Railway, where it can also be cancelled (or railway deployment list -s ${plan.service} -e ${plan.environment}, from a folder linked to the project).`,
        `If nothing was deployed, release it by hand: ${releaseCommand(plan).join(' ')}`,
      ]) io.log(line);
      return INTERRUPTED;
    }
    if (up.code !== 0) { io.log('The deploy failed.'); return up.code; }
    deployed = true;
    return 0;
  } finally {
    off();
    // Idempotent: releasing what was not held changes nothing. Never once railway up was cut short.
    if (!deployed && !(interrupted && upStarted)) {
      io.log('Battuta accepts new work again.');
      await io.run(releaseCommand(plan), dir).catch(() => {});
    }
    io.removeWorktree(dir);
  }
}

/** What a dry run shows for a commit it cannot read locally. */
export const DRY_RUN_SHA = 'UNKNOWN';

/** Runs git in `cwd`; its output, or it throws with what git said. Tests pass a fake one. */
export type GitRunner = (args: string[], cwd: string) => string;

const realGit: GitRunner = (args, cwd) => {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr.trim()}`);
  return r.stdout.trim();
};

/**
 * The real outside world. With `dryRun` nothing changes anywhere: no `git fetch`, no
 * worktree and no railway; it prints what it would run, and the commit is read from the local copy.
 */
export function realIo(repo: string, dryRun: boolean, o: { git?: GitRunner; print?: (line: string) => void } = {}): DeployIo {
  const git = o.git ?? realGit;
  const print = o.print ?? ((line: string) => console.log(line));
  let current: ChildProcess | null = null;
  const show = (cmd: string[]) => print(`$ ${cmd.map((a) => (/[\s"']/.test(a) ? JSON.stringify(a) : a)).join(' ')}`);
  return {
    resolve: (commit) => {
      const fetch = ['fetch', '--quiet', 'origin'];
      if (commit.startsWith('origin/')) {
        if (dryRun) show(['git', ...fetch]);
        else git(fetch, repo);
      }
      // Reading a ref changes nothing: a dry run does it too, from what is already here.
      const revParse = ['rev-parse', '--verify', `${commit}^{commit}`];
      if (!dryRun) return git(revParse, repo);
      let sha: string;
      try { sha = git(revParse, repo); } catch {
        // Never fetched here (a new branch): the real run fetches it first.
        print(`Dry run: nothing was fetched; ${commit} is not in this copy yet (a real run fetches it first).`);
        return DRY_RUN_SHA;
      }
      print(`Dry run: nothing was fetched; ${commit} is ${sha.slice(0, 7)} in this copy, which may be behind.`);
      return sha;
    },
    addWorktree: (sha) => {
      if (dryRun) {
        const dir = join(tmpdir(), 'battuta-deploy-XXXXXX', 'battuta');
        show(['git', 'worktree', 'add', '--detach', dir, sha]);
        return dir;
      }
      const dir = join(mkdtempSync(join(tmpdir(), 'battuta-deploy-')), 'battuta');
      git(['worktree', 'add', '--detach', dir, sha], repo);
      return dir;
    },
    removeWorktree: (dir) => {
      const args = ['worktree', 'remove', '--force', dir];
      if (dryRun) { show(['git', ...args]); return; }
      try { git(args, repo); } catch { /* already gone: the folder goes below anyway */ }
      rmSync(dirname(dir), { recursive: true, force: true });
    },
    run: (cmd, cwd) => {
      show(cmd);
      if (dryRun) return Promise.resolve({ code: 0, stdout: '' });
      return new Promise((resolve) => {
        // Its output is shown as it comes and kept, to look for wait-free's last line.
        const child = spawn(cmd[0]!, cmd.slice(1), { cwd, stdio: ['inherit', 'pipe', 'inherit'] });
        current = child;
        let stdout = '';
        child.stdout.on('data', (d: Buffer) => { stdout += d.toString('utf8'); process.stdout.write(d); });
        child.on('error', () => resolve({ code: 127, stdout }));
        child.on('close', (code) => { if (current === child) current = null; resolve({ code: code ?? 1, stdout }); });
      });
    },
    onInterrupt: (fn) => {
      // The first signal lets the deploy release and clean up; a second one leaves at once.
      let count = 0;
      // Ctrl+C reaches the command under way too; a SIGTERM sent to this script alone is passed on.
      const h = () => { if (++count > 1) process.exit(INTERRUPTED); fn(); current?.kill('SIGTERM'); };
      process.on('SIGINT', h);
      process.on('SIGTERM', h);
      return () => { process.off('SIGINT', h); process.off('SIGTERM', h); };
    },
    log: print,
  };
}

async function main(): Promise<number> {
  const plan = parseArgs(process.argv.slice(2), process.env);
  if ('error' in plan) { console.error(plan.error); return 2; }
  const repo = fileURLToPath(new URL('..', import.meta.url));
  return deploy(plan, realIo(repo, plan.dryRun));
}

if (import.meta.main) process.exitCode = await main();
