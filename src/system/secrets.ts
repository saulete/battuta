import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { writeJsonAtomic } from './store.ts';
import { SecretsFile, type ResealResult, type SecretsFileState, type StartOf } from './secrets-file.ts';
import { withoutSecrets } from './exec.ts';

/**
 * The system's secret store (spec 4): the only place a provider key lives. macOS keychain
 * (`security`), Linux libsecret (`secret-tool`), Windows DPAPI in `~/.battuta/secrets.dpapi`
 * (readable only inside the user's session), Battuta's own encrypted file in a container or a Linux
 * without Secret Service (secrets-file.ts), and `BATTUTA_SECRET_<NAME>`, which wins over any of
 * them. A secret never goes in a program's arguments (they are visible to every process): always
 * through stdin.
 * `BATTUTA_SECRETS=env` keeps to the variables on any system, `file` uses the file (SECRETS_STORE).
 */
export type SecretsKind = 'keychain' | 'libsecret' | 'dpapi' | 'file' | 'env';

export interface Secrets {
  readonly kind: SecretsKind;
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
  /** Whether the store works here; when not, why (for Estado). */
  check(): Promise<{ ok: boolean; reason?: string }>;
  /**
   * The last characters of the key a valid `BATTUTA_SECRET_<NAME>` gives (it wins, so a key typed in
   * the page would be ignored), or null when no valid variable gives one.
   */
  variableHint?(name: string): string | null;
  /** A saved key that waits to be typed again: a restore changed where it goes (held-keys.ts). */
  held?(name: string): boolean;
  /** The encrypted file: entries sealed with a previous master key pass to the current one (at start). */
  reseal?(): Promise<ResealResult>;
  /** The encrypted file: entries waiting for the current key and entries no key here opens (Estado). */
  state?(): Promise<SecretsFileState>;
  /** A value longer than one store entry (an OAuth refresh and its client), kept in pieces. */
  getLong?(name: string): Promise<string | null>;
  setLong?(name: string, value: string): Promise<void>;
  deleteLong?(name: string): Promise<void>;
}

/** One entry's value cap is 1024; a long value is split into pieces under it. */
const LONG_CHUNK = 900;
const LONG_MAX = 100;

/**
 * A secret store with long values: one value split into `<name>.0`, `<name>.1`… and
 * `<name>.count`, each a normal entry of the store below (keychain, libsecret, DPAPI or file).
 * Tokens stay as printable as any other key: the caller stores base64url.
 */
export function withLongSecrets(s: Secrets): Secrets {
  const countName = (name: string) => `${name}.count`;
  const chunkName = (name: string, i: number) => `${name}.${i}`;
  const store = s as Secrets & Required<Pick<Secrets, 'getLong' | 'setLong' | 'deleteLong'>>;
  const count = async (name: string): Promise<number> => {
    const v = await s.get(countName(name)).catch(() => null);
    return v && /^\d{1,3}$/.test(v) ? Number(v) : 0;
  };
  store.getLong = async (name) => {
    const n = await count(name);
    if (n > 0) {
      const parts: string[] = [];
      for (let i = 0; i < n; i++) {
        const part = await s.get(chunkName(name, i));
        if (part === null) return null;
        parts.push(part);
      }
      return parts.join('');
    }
    return s.get(name);
  };
  store.setLong = async (name, value) => {
    await store.deleteLong(name);
    if (value.length <= LONG_CHUNK) {
      await s.set(name, value);
      return;
    }
    const chunks = value.match(new RegExp(`[\\s\\S]{1,${LONG_CHUNK}}`, 'g')) ?? [];
    if (chunks.length > LONG_MAX) throw new SecretError('failed');
    for (let i = 0; i < chunks.length; i++) await s.set(chunkName(name, i), chunks[i]!);
    await s.set(countName(name), String(chunks.length));
  };
  store.deleteLong = async (name) => {
    const n = await count(name);
    for (let i = 0; i < n; i++) await s.delete(chunkName(name, i));
    await s.delete(countName(name));
    await s.delete(name);
  };
  return store;
}

/** What a program said: its code (null when it did not run or was stopped), its output, the end of its errors. */
export interface RunOutcome { code: number | null; stdout: string; stderr?: string; timedOut?: boolean; error?: string }
export type Runner = (file: string, args: string[], input?: string, opts?: { timeoutMs?: number }) => Promise<RunOutcome>;

/** `locked`: the system's keychain is there but locked (or did not answer): unlock it and try again. */
export type SecretErrorCode = 'bad-name' | 'bad-value' | 'unavailable' | 'read-only' | 'failed' | 'locked';
export class SecretError extends Error {
  readonly code: SecretErrorCode;
  constructor(code: SecretErrorCode) { super(code); this.code = code; }
}

const SERVICE = 'battuta';
const NAME = /^[a-z0-9][a-z0-9._-]{0,99}$/;
/** Keys are tokens: printable ASCII without spaces, quotes or backslashes (they would need escaping). */
const VALUE = /^[\x21\x23-\x5b\x5d-\x7e]{1,1024}$/;

/**
 * The choice of store. With `BATTUTA_SECRETS=env`, keys are only read from `BATTUTA_SECRET_*` and none
 * can be saved, whatever the system: the demo always sets it, so a key typed in its Ajustes never
 * reaches the person's real keychain, and it is how whoever runs a server forbids saved keys. With
 * `file`, Battuta's encrypted file on any system. Any other value counts as `env` (a typo must not
 * reach a real keychain), said once in the log without the value. Unset: the file in a container,
 * the system's store elsewhere.
 */
export const SECRETS_STORE = 'BATTUTA_SECRETS';
type Asked = 'env' | 'file' | null;
let unknownSaid = false;
function asked(env: Record<string, string | undefined>): Asked {
  const v = env[SECRETS_STORE]?.trim().toLowerCase();
  if (!v) return null;
  if (v === 'env' || v === 'file') return v;
  if (!unknownSaid) {
    unknownSaid = true;
    console.warn(`secrets: the value of ${SECRETS_STORE} is not recognized (only env or file); keys are only read from BATTUTA_SECRET_* variables`);
  }
  return 'env';
}

export const envName = (name: string): string => `BATTUTA_SECRET_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;

const runProcess: Runner = (file, args, input, opts) => new Promise((resolve) => {
  let stdout = '';
  let stderr = '';
  let settled = false;
  const done = (code: number | null, extra: Partial<RunOutcome> = {}) => { if (!settled) { settled = true; resolve({ code, stdout, stderr, ...extra }); } };
  let child;
  try {
    // Its messages in English whatever the machine's language: the Linux probe reads them.
    child = spawn(file, args, { windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'], env: { ...withoutSecrets(), LC_ALL: 'C', LANGUAGE: 'C' } });
  } catch (e) {
    done(null, { error: (e as NodeJS.ErrnoException).code ?? 'spawn' });
    return;
  }
  const timer = setTimeout(() => { child.kill(); done(null, { timedOut: true }); }, opts?.timeoutMs ?? 15_000);
  child.stdout.on('data', (d: Buffer) => { stdout += d.toString(); });
  // Only its end, to tell «not found» from «no service» or «locked»; never shown to anyone.
  child.stderr.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-2048); });
  child.on('error', (e: NodeJS.ErrnoException) => { clearTimeout(timer); done(null, { error: e.code ?? 'spawn' }); });
  child.on('close', (code) => { clearTimeout(timer); done(code); });
  child.stdin.on('error', () => {});
  child.stdin.end(input ?? '');
});

function checkName(name: string): void {
  if (!NAME.test(name)) throw new SecretError('bad-name');
}
function checkValue(value: string): void {
  if (!VALUE.test(value)) throw new SecretError('bad-value');
}

export interface SecretsOptions {
  platform?: NodeJS.Platform;
  env?: Record<string, string | undefined>;
  /** The server's folder: the Windows file and the file store's generated master key. */
  home: string;
  /** The person's data folder, for the file store (the server's folder when not given). */
  dataHome?: string;
  /** The person the file store's file is for (the principal's id); `local` when not given. */
  owner?: string;
  run?: Runner;
  /** Only for tests on macOS: a throwaway keychain instead of the login one. */
  keychain?: string;
  /** A process's start, for the encrypted file's lock between processes (process-identity.ts). */
  startOf?: StartOf;
  /** The only person of its server (no extension): the generated key may then be removed (secrets-file.ts). */
  onePerson?: boolean;
}

const badVariableSaid = new Set<string>();

export function createSecrets(o: SecretsOptions): Secrets {
  const platform = o.platform ?? process.platform;
  const env = o.env ?? process.env;
  const run = o.run ?? runProcess;
  // A variable is a key only when it looks like one, spaces around it aside: an empty or malformed
  // one (spaces or quotes inside) counts as not set, said once by name, never its value.
  const fromEnv = (name: string): string | null => {
    const v = env[envName(name)]?.trim();
    if (!v) return null;
    if (VALUE.test(v)) return v;
    if (!badVariableSaid.has(envName(name))) {
      badVariableSaid.add(envName(name));
      console.warn(`secrets: ${envName(name)} is not a valid key (spaces, quotes or backslashes inside); it is ignored`);
    }
    return null;
  };
  const file = () => new SecretsFile({ serverHome: o.home, dataHome: o.dataHome ?? o.home, owner: o.owner ?? 'local', env, onePerson: o.onePerson === true, ...(o.startOf ? { startOf: o.startOf } : {}) });
  const store = (): Secrets => {
    const choice = asked(env);
    if (choice === 'env') return envOnly(fromEnv);
    if (choice === 'file' || env.BATTUTA_CONTAINER === '1') return fileStore(file(), fromEnv);
    if (platform === 'darwin') return keychain(run, fromEnv, o.keychain);
    if (platform === 'win32') return dpapi(run, fromEnv, join(o.home, 'secrets.dpapi'));
    if (platform === 'linux') return linuxStore(run, fromEnv, file(), env);
    return envOnly(fromEnv);
  };
  return withLongSecrets(Object.assign(store(), { variableHint: (name: string) => { const v = fromEnv(name); return v === null ? null : keyHint(v); } }));
}

function envOnly(fromEnv: (n: string) => string | null): Secrets {
  return {
    kind: 'env',
    get: async (name) => { checkName(name); return fromEnv(name); },
    set: async () => { throw new SecretError('read-only'); },
    delete: async () => { throw new SecretError('read-only'); },
    check: async () => ({ ok: false, reason: 'env-only' }),
  };
}

function fileStore(file: SecretsFile, fromEnv: (n: string) => string | null): Secrets {
  return {
    kind: 'file',
    get: async (name) => {
      checkName(name);
      return fromEnv(name) ?? (await file.get(name).catch(() => { throw new SecretError('unavailable'); }));
    },
    set: async (name, value) => {
      checkName(name);
      checkValue(value);
      let saved: boolean;
      try { saved = await file.set(name, value); } catch { throw new SecretError('failed'); }
      if (!saved) throw new SecretError('unavailable');
    },
    delete: async (name) => {
      checkName(name);
      await file.delete(name).catch(() => { throw new SecretError('failed'); });
    },
    check: () => file.check(),
    reseal: () => file.reseal(),
    state: () => file.state(),
  };
}

/**
 * Linux: Secret Service when it is really there, else Battuta's encrypted file. Asked once, at the
 * first use, with a lookup that tells three answers apart:
 * - no `secret-tool`, no session bus, or no service behind it: the file;
 * - the service says it has no collection to keep keys in: the file;
 * - the service is there but locked, or does not answer in time: it stays the keychain, a save says
 *   «unlock it» and it is asked again next time. A key never goes to the file because the keychain was
 *   locked for a moment.
 * Reading goes variable, file, keychain: a machine that loses or gains its desktop never loses a key.
 * A save to the keychain removes that name from the file, and a delete removes it from both.
 */
type LinuxProbe = 'keychain' | 'locked' | 'no-service' | 'no-collection';
const PROBE_ACCOUNT = 'battuta.probe';
export function linuxProbeOf(r: RunOutcome): LinuxProbe {
  // Only a missing program is «no secret-tool»; any other failure to start (too many files, no memory)
  // passes and is asked again, never sending keys to the file.
  if (r.error === 'ENOENT') return 'no-service';
  if (r.timedOut || (r.code === null && r.error)) return 'locked';
  const err = (r.stderr ?? '').toLowerCase();
  // Found, or «not found» said with nothing on its errors: the service answered.
  if (r.code === 0 || (r.code === 1 && !err.trim())) return 'keychain';
  if (/not provided by any \.service files|serviceunknown|name has no owner|is not activatable|cannot autolaunch|could not connect|failed to connect|connection refused|no such file or directory/.test(err)) return 'no-service';
  if (/no such (secret )?collection|nosuchobject|object does not exist at path/.test(err)) return 'no-collection';
  return 'locked';
}

function linuxStore(run: Runner, fromEnv: (n: string) => string | null, file: SecretsFile, env: Record<string, string | undefined>): Secrets {
  const keys = libsecret(run, () => null);
  let probed: LinuxProbe | null = null;
  let probedAt = 0;
  const probe = async (): Promise<LinuxProbe> => {
    // A keychain that works stays known; «none» is asked again after a minute (a service that starts
    // later); «locked» every time.
    if (probed === 'keychain' || (probed && probed !== 'locked' && Date.now() - probedAt < 60_000)) return probed;
    probedAt = Date.now();
    // The session's bus: its variable, or where systemd puts it when the variable is not passed on.
    const runtime = env.XDG_RUNTIME_DIR?.trim();
    if (!env.DBUS_SESSION_BUS_ADDRESS?.trim() && !(runtime && existsSync(join(runtime, 'bus')))) return (probed = 'no-service');
    probed = linuxProbeOf(await run('secret-tool', ['lookup', 'service', SERVICE, 'account', PROBE_ACCOUNT], undefined, { timeoutMs: 5000 }));
    return probed;
  };
  const onFile = (p: LinuxProbe) => p === 'no-service' || p === 'no-collection';
  const files = fileStore(file, () => null);
  return {
    get kind(): SecretsKind { return probed && onFile(probed) ? 'file' : 'libsecret'; },
    get: async (name) => {
      checkName(name);
      const e = fromEnv(name);
      if (e) return e;
      const saved = await files.get(name).catch(() => null);
      if (saved !== null) return saved;
      return (await probe()) === 'keychain' ? keys.get(name) : null;
    },
    set: async (name, value) => {
      checkName(name);
      checkValue(value);
      const p = await probe();
      if (onFile(p)) return files.set(name, value);
      if (p === 'locked') throw new SecretError('locked');
      try {
        await keys.set(name, value);
      } catch (e) {
        // It stopped answering: asked again next time, never written to the file instead.
        probed = null;
        throw e instanceof SecretError && e.code === 'unavailable' ? new SecretError('locked') : e;
      }
      await files.delete(name).catch(() => {});
    },
    delete: async (name) => {
      checkName(name);
      await files.delete(name);
      const p = await probe();
      // Locked: said, so that a removed provider's key does not stay behind in the keychain unnoticed.
      if (p === 'locked') throw new SecretError('locked');
      if (p === 'keychain') await keys.delete(name);
    },
    check: async () => {
      const p = await probe();
      if (p === 'locked') return { ok: false, reason: 'locked' };
      if (p === 'keychain') return { ok: true };
      const f = await file.check();
      return f.ok ? { ok: true, reason: 'no-secret-service' } : f;
    },
    reseal: () => file.reseal(),
    state: () => file.state(),
  };
}

function keychain(run: Runner, fromEnv: (n: string) => string | null, file?: string): Secrets {
  const SECURITY = '/usr/bin/security';
  const kc = file ? [file] : [];
  const get = async (name: string): Promise<string | null> => {
    checkName(name);
    const e = fromEnv(name);
    if (e) return e;
    const r = await run(SECURITY, ['find-generic-password', '-s', SERVICE, '-a', name, '-w', ...kc]);
    if (r.code === 0) return r.stdout.replace(/\r?\n$/, '');
    if (r.code === 44) return null;
    throw new SecretError('unavailable');
  };
  return {
    kind: 'keychain',
    get,
    set: async (name, value) => {
      checkName(name);
      checkValue(value);
      // `security -i` reads the command from stdin: the key never shows in the process list.
      const line = `add-generic-password -U -s ${SERVICE} -a ${name} -w "${value}"${file ? ` "${file}"` : ''}\n`;
      const r = await run(SECURITY, ['-i'], line);
      if (r.code !== 0 || (await get(name)) !== value) throw new SecretError('failed');
    },
    delete: async (name) => {
      checkName(name);
      const r = await run(SECURITY, ['delete-generic-password', '-s', SERVICE, '-a', name, ...kc]);
      if (r.code !== 0 && r.code !== 44) throw new SecretError('failed');
    },
    check: async () => {
      const r = await run(SECURITY, ['list-keychains']);
      return r.code === 0 ? { ok: true } : { ok: false, reason: 'no-security' };
    },
  };
}

function libsecret(run: Runner, fromEnv: (n: string) => string | null): Secrets {
  const TOOL = 'secret-tool';
  return {
    kind: 'libsecret',
    get: async (name) => {
      checkName(name);
      const e = fromEnv(name);
      if (e) return e;
      const r = await run(TOOL, ['lookup', 'service', SERVICE, 'account', name]);
      if (r.code === null) throw new SecretError('unavailable');
      return r.code === 0 && r.stdout ? r.stdout.replace(/\r?\n$/, '') : null;
    },
    set: async (name, value) => {
      checkName(name);
      checkValue(value);
      const r = await run(TOOL, ['store', `--label=Battuta: ${name}`, 'service', SERVICE, 'account', name], value);
      if (r.code !== 0) throw new SecretError(r.code === null ? 'unavailable' : /locked|prompt.*dismissed/i.test(r.stderr ?? '') ? 'locked' : 'failed');
    },
    delete: async (name) => {
      checkName(name);
      const r = await run(TOOL, ['clear', 'service', SERVICE, 'account', name]);
      if (r.code === null) throw new SecretError('unavailable');
    },
    check: async () => {
      const r = await run(TOOL, ['--version']);
      return r.code === 0 ? { ok: true } : { ok: false, reason: 'no-secret-tool' };
    },
  };
}

/** Windows: each value encrypted with the user's DPAPI key by PowerShell, kept in one JSON file. */
function dpapi(run: Runner, fromEnv: (n: string) => string | null, file: string): Secrets {
  const PS = 'powershell.exe';
  const script = (op: 'Protect' | 'Unprotect') => [
    '-NoProfile', '-NonInteractive', '-Command',
    'Add-Type -AssemblyName System.Security;$i=[Console]::In.ReadToEnd().Trim();' +
    (op === 'Protect'
      ? '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($i),$null,\'CurrentUser\'))'
      : '[Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($i),$null,\'CurrentUser\'))'),
  ];
  const load = async (): Promise<Record<string, string>> => {
    try {
      const d = JSON.parse(await readFile(file, 'utf8')) as unknown;
      return d && typeof d === 'object' && !Array.isArray(d) ? (d as Record<string, string>) : {};
    } catch {
      return {};
    }
  };
  return {
    kind: 'dpapi',
    get: async (name) => {
      checkName(name);
      const e = fromEnv(name);
      if (e) return e;
      const blob = (await load())[name];
      if (!blob) return null;
      const r = await run(PS, script('Unprotect'), blob);
      if (r.code !== 0) throw new SecretError('unavailable');
      return r.stdout.replace(/\r?\n$/, '');
    },
    set: async (name, value) => {
      checkName(name);
      checkValue(value);
      const r = await run(PS, script('Protect'), value);
      const blob = r.stdout.trim();
      if (r.code !== 0 || !/^[A-Za-z0-9+/=]+$/.test(blob)) throw new SecretError('failed');
      await writeJsonAtomic(file, { ...(await load()), [name]: blob }, { mode: 0o600 });
    },
    delete: async (name) => {
      checkName(name);
      const all = await load();
      if (!(name in all)) return;
      delete all[name];
      await writeJsonAtomic(file, all, { mode: 0o600 });
    },
    check: async () => {
      const r = await run(PS, ['-NoProfile', '-NonInteractive', '-Command', 'exit 0']);
      return r.code === 0 ? { ok: true } : { ok: false, reason: 'no-powershell' };
    },
  };
}

/** The last characters of a key, for «guardada (…a4f2)». */
export const keyHint = (value: string): string => value.slice(-4);
