import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { chmod, stat } from 'node:fs/promises';

/**
 * The terminal's process (spec 6), through `node-pty` when it is installed (an optional
 * dependency: without it the tab says why and how to fix it). The shell comes from the system:
 * SHELL, or ComSpec / PowerShell on Windows — never written by hand.
 */
export interface Pty {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  pause(): void;
  resume(): void;
  onData(cb: (d: string) => void): void;
  onExit(cb: (code: number) => void): void;
  /** The process in the foreground, or ''. On Windows node-pty gives the shell. */
  process(): string;
}

type NodePty = { spawn(file: string, args: string[], o: { name: string; cols: number; rows: number; cwd: string; env: Record<string, string> }): {
  write(d: string): void; resize(c: number, r: number): void; kill(signal?: string): void; pause(): void; resume(): void;
  onData(cb: (d: string) => void): unknown; onExit(cb: (e: { exitCode: number }) => void): unknown;
} };

let loaded: NodePty | null = null;
/** node-pty, or null when it is not installed (or its native part did not build). A failure is not remembered: installing it works without restarting Battuta. */
export async function loadPty(): Promise<NodePty | null> {
  if (loaded) return loaded;
  // A variable keeps bundlers and type checks from requiring it.
  const name = 'node-pty';
  await fixHelper();
  loaded = await import(name).then((m: { default?: NodePty } & NodePty) => m.default ?? m, () => null);
  return loaded;
}

/**
 * node-pty 1.1 ships its macOS helper without the execute bit when npm unpacks it, and then every
 * spawn fails («posix_spawnp failed»). Battuta sets the bit on that one file of its own dependency.
 */
async function fixHelper(): Promise<void> {
  if (process.platform === 'win32') return;
  try {
    const root = dirname(createRequire(import.meta.url).resolve('node-pty/package.json'));
    const helper = join(root, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper');
    const st = await stat(helper);
    if ((st.mode & 0o111) === 0) await chmod(helper, 0o755);
  } catch { /* not installed, or built from source: nothing to fix */ }
}

export function shellFor(env: Record<string, string | undefined>, platform: NodeJS.Platform = process.platform): { file: string; args: string[] } {
  if (platform === 'win32') return env.ComSpec?.toLowerCase().includes('powershell') ? { file: env.ComSpec, args: [] } : { file: 'powershell.exe', args: ['-NoLogo'] };
  return { file: env.SHELL || '/bin/sh', args: ['-l'] };
}

/** Null when node-pty is missing; throws (with the reason) when the shell cannot start. */
export async function spawnPty(cwd: string, env: Record<string, string | undefined>, cols: number, rows: number): Promise<Pty | null> {
  const p = await loadPty();
  if (!p) return null;
  const sh = shellFor(env);
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (typeof v === 'string') clean[k] = v;
  clean.TERM = 'xterm-256color';
  const proc = p.spawn(sh.file, sh.args, { name: 'xterm-256color', cols, rows, cwd, env: clean });
  return {
    write: (d) => proc.write(d),
    resize: (c, r) => { try { proc.resize(c, r); } catch { /* exited */ } },
    kill: () => {
      try { proc.kill(); } catch { /* gone */ }
      // A shell that ignores the hang-up is stopped for good a moment later.
      setTimeout(() => { try { proc.kill('SIGKILL'); } catch { /* gone */ } }, 2000).unref();
    },
    pause: () => { try { proc.pause(); } catch { /* gone */ } },
    resume: () => { try { proc.resume(); } catch { /* gone */ } },
    onData: (cb) => { proc.onData(cb); },
    onExit: (cb) => { proc.onExit((e) => cb(e.exitCode)); },
    process: () => (proc as unknown as { process?: string }).process ?? '',
  };
}
