import { execFile } from 'node:child_process';
import { readFile as fsReadFile } from 'node:fs/promises';
import { withoutSecrets } from './exec.ts';
import { powershellPath } from './confirm-dialog.ts';

/**
 * Which account opened a connection to Battuta, for «Entrar en este equipo» (spec 4). Every
 * account of a machine reaches 127.0.0.1, so before the question is shown Battuta checks that the
 * browser runs as the account Battuta runs as: otherwise another account could make the question
 * appear on this person's screen. `unknown` (no tool, an error, a lookup over its time) is a no.
 *
 * - Linux: `/proc/net/tcp` and `tcp6` give the uid of each socket, no program needed.
 * - macOS: `lsof` lists the sockets with their process's uid.
 * - Windows: PowerShell finds the process of the client's end and compares its owner with this one.
 */
export type PeerOwner = 'same' | 'other' | 'unknown';

/** How long the lookup may take: lsof can hang on a network disk, and PowerShell is slow to start. */
export const PEER_OWNER_TIMEOUT_MS = { unix: 3000, win32: 8000 } as const;

/** 127.0.0.1 as /proc/net/tcp writes it, and as an IPv4-mapped address in tcp6. */
const LOOPBACK = ['0100007F', '0000000000000000FFFF00000100007F'];
const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, '0');

/** The uid of the client's end (`peerPort` → `serverPort`, established) in a /proc/net/tcp listing. */
export function ownerFromProcNet(text: string, peerPort: number, serverPort: number): number | null {
  for (const line of text.split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 8) continue;
    const [, local, remote, state, , , , uid] = f;
    // Both ends exactly 127.0.0.1 with these ports: a socket to another host with the same pair of
    // ports is someone else's connection.
    if (state !== '01' || !LOOPBACK.some((a) => local === `${a}:${hex4(peerPort)}`) || !LOOPBACK.some((a) => remote === `${a}:${hex4(serverPort)}`)) continue;
    const n = Number(uid);
    if (Number.isInteger(n) && n >= 0) return n;
  }
  return null;
}

/** The uid of the process whose own end is the client's, in lsof's `-F pun` output. */
export function ownerFromLsof(out: string, peerPort: number, serverPort: number): number | null {
  let uid: number | null = null;
  const want = `127.0.0.1:${peerPort}->127.0.0.1:${serverPort}`;
  for (const line of out.split('\n')) {
    if (line.startsWith('p')) uid = null;
    else if (line.startsWith('u')) { const n = Number(line.slice(1)); uid = Number.isInteger(n) ? n : null; }
    else if (line.startsWith('n') && line.slice(1).trim() === want && uid !== null) return uid;
  }
  return null;
}

// The ports go in the environment, read as integers: nothing is put inside the script.
const WIN_SCRIPT = [
  '$ErrorActionPreference="Stop"',
  'try{',
  '$c=Get-NetTCPConnection -LocalAddress 127.0.0.1 -LocalPort ([int]$env:BATTUTA_PEER_PORT) -RemotePort ([int]$env:BATTUTA_SERVER_PORT) -State Established | Select-Object -First 1',
  '$p=Get-CimInstance Win32_Process -Filter ("ProcessId="+[int]$c.OwningProcess)',
  '$o=Invoke-CimMethod -InputObject $p -MethodName GetOwner',
  "if($o.ReturnValue -ne 0){'unknown'}elseif(($o.Domain+'\\'+$o.User) -eq [System.Security.Principal.WindowsIdentity]::GetCurrent().Name){'same'}else{'other'}",
  "}catch{'unknown'}",
].join(';');

export interface PeerOwnerOptions {
  platform?: NodeJS.Platform;
  /** This process's uid (tests). */
  uid?: number;
  readFile?: (path: string) => Promise<string>;
  /** Where the system folder is (Windows); this process's environment by default. */
  env?: Record<string, string | undefined>;
  run?: (program: string, args: string[], o: { timeoutMs: number; env?: NodeJS.ProcessEnv }) => Promise<{ code: number | null; stdout: string; timedOut: boolean }>;
}

const run: NonNullable<PeerOwnerOptions['run']> = (program, args, o) => new Promise((done) => {
  execFile(program, args, { timeout: o.timeoutMs, windowsHide: true, env: o.env ?? withoutSecrets() }, (err, stdout) => {
    const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
    done({ code: e ? (typeof e.code === 'number' ? e.code : null) : 0, stdout: String(stdout), timedOut: !!e?.killed });
  });
});

const compare = (uid: number | null, mine: number | undefined): PeerOwner => (uid === null || mine === undefined ? 'unknown' : uid === mine ? 'same' : 'other');

/** Whether the connection from `peerPort` to Battuta's `serverPort` was opened by this account. */
export async function peerOwner(peerPort: number, serverPort: number, o: PeerOwnerOptions = {}): Promise<PeerOwner> {
  const platform = o.platform ?? process.platform;
  const exec = o.run ?? run;
  const mine = o.uid ?? process.getuid?.();
  try {
    if (platform === 'linux') {
      const read = o.readFile ?? ((f: string) => fsReadFile(f, 'utf8'));
      for (const file of ['/proc/net/tcp', '/proc/net/tcp6']) {
        const uid = ownerFromProcNet(await read(file).catch(() => ''), peerPort, serverPort);
        if (uid !== null) return compare(uid, mine);
      }
      return 'unknown';
    }
    if (platform === 'darwin') {
      const r = await exec('/usr/sbin/lsof', ['-nP', '-w', '-a', `-iTCP@127.0.0.1:${peerPort}`, '-sTCP:ESTABLISHED', '-Fpun'], { timeoutMs: PEER_OWNER_TIMEOUT_MS.unix });
      if (r.timedOut || r.code !== 0) return 'unknown';
      return compare(ownerFromLsof(r.stdout, peerPort, serverPort), mine);
    }
    if (platform === 'win32') {
      const base = o.env ?? process.env;
      const ps = powershellPath(base);
      if (!ps) return 'unknown';
      const env = { ...withoutSecrets(base), BATTUTA_PEER_PORT: String(peerPort), BATTUTA_SERVER_PORT: String(serverPort) };
      const r = await exec(ps, ['-NoProfile', '-NonInteractive', '-Command', WIN_SCRIPT], { timeoutMs: PEER_OWNER_TIMEOUT_MS.win32, env });
      if (r.timedOut) return 'unknown';
      const out = r.stdout.trim();
      return out === 'same' || out === 'other' ? out : 'unknown';
    }
  } catch { /* unknown */ }
  return 'unknown';
}
