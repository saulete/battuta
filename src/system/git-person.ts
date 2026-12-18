import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { join } from 'node:path';
import { withoutSecrets } from './exec.ts';

/** The person's own git config, inside their data folder. */
export const PERSON_GIT_CONFIG = 'gitconfig';

const DEV_NULL = process.platform === 'win32' ? 'NUL' : '/dev/null';

/**
 * Several people: what a session, the terminal or a commit of Battuta never inherits from the
 * process's global config. An empty `credential.helper` clears the list; signing and its programs
 * and key are turned off; ssh uses no agent, no default identity file and no administrator's
 * command. Everything else in the global config (aliases, `safe.directory`…) stays.
 */
export const PERSON_GIT_NEUTRAL: [string, string][] = [
  ['credential.helper', ''],
  ['commit.gpgsign', 'false'],
  ['tag.gpgsign', 'false'],
  ['user.signingkey', ''],
  ['gpg.format', 'openpgp'],
  ['gpg.program', 'false'],
  ['gpg.ssh.program', 'false'],
  ['gpg.ssh.defaultKeyCommand', 'false'],
  ['core.sshCommand', `ssh -o IdentitiesOnly=yes -o IdentityAgent=none -o IdentityFile=none -o BatchMode=yes -F ${DEV_NULL}`],
];

/** The keys of the person's own config that are theirs to keep: credentials, signing, ssh and http. */
const PERSON_KEYS = '^(credential\\..*helper|commit\\.gpgsign|tag\\.gpgsign|user\\.signingkey|gpg\\..*|core\\.sshcommand|http\\..*|url\\..*)$';

/**
 * The person's own credential, signing and ssh settings, from `gitconfig` in their data folder.
 * Read when used, not only at start: the file is small and whoever manages it may change it. The
 * mtime is the cache: unchanged, the last values are returned. Read with `--file` only, so no
 * system or global scope creeps in; a missing or unreadable file means none of these values.
 */
export class PersonGitConfig {
  private own: [string, string][] = [];
  private mtime: number | null | undefined;
  private readonly home: string;
  private readonly git: string | null;
  constructor(home: string, git: string | null) {
    this.home = home;
    this.git = git;
  }

  read(): [string, string][] {
    const file = join(this.home, PERSON_GIT_CONFIG);
    let mtime: number | null = null;
    try { mtime = statSync(file).mtimeMs; } catch { mtime = null; }
    if (this.mtime !== undefined && mtime === this.mtime) return this.own;
    this.mtime = mtime;
    this.own = this.readFile(file);
    return this.own;
  }

  private readFile(file: string): [string, string][] {
    if (!this.git) return [];
    const env: NodeJS.ProcessEnv = { ...withoutSecrets(), GIT_CONFIG_NOSYSTEM: '1' };
    for (const k of Object.keys(env)) {
      if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|NAMESPACE|PREFIX|CONFIG_)/.test(k)) delete env[k];
    }
    try {
      const out = execFileSync(this.git, ['config', '--file', file, '--includes', '-z', '--get-regexp', PERSON_KEYS], { env, timeout: 10_000, windowsHide: true, maxBuffer: 1024 * 1024, encoding: 'utf8' });
      const entries: [string, string][] = [];
      for (const entry of out.split('\0').filter(Boolean)) {
        const nl = entry.indexOf('\n');
        if (nl > 0) entries.push([entry.slice(0, nl), entry.slice(nl + 1)]);
      }
      return entries;
    } catch { return []; }
  }
}
