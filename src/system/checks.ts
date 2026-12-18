import { resolveClaude, type ResolvedClaude } from './claude-cli.ts';
import { gitAuthor } from './git.ts';
import type { Author } from './git-author.ts';
import { run, which, withoutSecrets } from './exec.ts';
import { findGit } from './git-bin.ts';
import { loadPty } from './pty.ts';
import { rcloneStatus } from './rclone.ts';
import { createSecrets, type Secrets } from './secrets.ts';
import { resolvePaths } from './paths.ts';
import { GIT_MAC_TOOLS } from '../shared/api.ts';
import { otherInstalls, type ClaudeInstall } from '../shared/claude-installs.ts';

export interface Check {
  id: 'node' | 'claude' | 'git' | 'gitAuthor' | 'gh' | 'terminal' | 'rclone' | 'secrets';
  ok: boolean;
  required: boolean;
  version: string | null;
  detail: string | null;
  /** Claude Code's: the other installs found besides the one in use. */
  others?: ClaudeInstall[];
}

const MIN_NODE = 24;

/** The start-up checks shown in Estado and by `battuta doctor`. */
export async function runChecks(env: Record<string, string | undefined> = process.env, resolved?: ResolvedClaude, o: { secrets?: Secrets; onePerson?: boolean; author?: Author | null } = {}): Promise<Check[]> {
  const nodeMajor = Number(process.versions.node.split('.')[0]);
  const node: Check = { id: 'node', ok: nodeMajor >= MIN_NODE, required: true, version: process.versions.node, detail: `>=${MIN_NODE}` };

  // One resolver for sessions, the bridge, routines, auth and this check: the copy the SDK ships is
  // a usable engine too, so «claude is missing» is only said when neither responds.
  const claudeFound = resolved ?? await resolveClaude(env);
  const claude: Check = {
    id: 'claude', ok: claudeFound.ok, required: true, version: claudeFound.version,
    detail: claudeFound.source === 'bundled' ? 'bundled' : claudeFound.path,
    ...((o) => (o.length ? { others: o } : {}))(otherInstalls(claudeFound)),
  };

  // Looked for again on every check, not kept from the start: tools installed meanwhile show up.
  const found = await findGit(env);
  const gitPath = found.path;
  const gitVersion = gitPath ? await run(gitPath, ['--version']) : null;
  // Missing on a Mac with only the system's stand-in: Estado offers the command line tools.
  const git: Check = { id: 'git', ok: !!gitVersion, required: true, version: gitVersion?.replace(/^git version\s*/, '') ?? null, detail: gitPath ?? (found.macTools ? GIT_MAC_TOOLS : null) };

  // Who signs the commits: without it, the first commit of a session fails (seen on a server). With
  // several people it is the one of the person looking, never the process's global config.
  const author = o.author !== undefined ? o.author : gitPath ? await gitAuthor(env) : null;
  const gitAuthorCheck: Check = { id: 'gitAuthor', ok: !!author, required: false, version: author ? `${author.name} <${author.email}>` : null, detail: null };

  // Optional: without them, only cloning from your GitHub list or the terminal tab is missing.
  const ghPath = await which('gh', env);
  const ghVersion = ghPath ? await run(ghPath, ['--version']) : null;
  const ghAuth = ghPath ? (await run(ghPath, ['auth', 'status'], { timeoutMs: 8000, env: withoutSecrets(env) })) !== null : false;
  const gh: Check = { id: 'gh', ok: !!ghVersion && ghAuth, required: false, version: ghVersion?.split('\n')[0]?.replace(/^gh version\s*/, '').split(' ')[0] ?? null, detail: ghVersion ? (ghAuth ? 'signed-in' : 'signed-out') : null };
  const terminal: Check = { id: 'terminal', ok: !!(await loadPty()), required: false, version: null, detail: null };
  // Optional: without it, only «Carpetas conectadas» is missing.
  const rclone = await rcloneStatus(env);
  const rcloneCheck: Check = { id: 'rclone', ok: rclone.ok, required: false, version: rclone.version, detail: rclone.path };
  // Where provider keys go (spec 4): without it, only providers that need no key. Battuta gives the
  // person's own store; without it (the command line), the server's folder, and never «can be removed».
  const secrets = await secretsCheck(o.secrets ?? createSecrets({ home: resolvePaths(env).battutaHome, env }), env, { onePerson: o.secrets ? o.onePerson === true : false });
  return [node, claude, git, gitAuthorCheck, gh, terminal, rcloneCheck, secrets];
}

/**
 * Estado › Almacén de claves. Battuta's encrypted file says where its master key comes from (after a
 * move to the variable, the new mode), what is left of a rotation, or why nothing can be saved: a
 * malformed BATTUTA_SECRETS_KEY, a generated key's file that is not a key, a locked keychain. Never a
 * key; `version` carries a count. It reads the file of the person looking: with several people it
 * never says that BATTUTA_SECRETS_KEY_OLD can be removed, as it cannot know about the others.
 */
export async function secretsCheck(store: Secrets, env: Record<string, string | undefined>, o: { onePerson: boolean }): Promise<Check> {
  const state = await store.check();
  let detail: string = store.kind;
  let version: string | null = null;
  if (!state.ok && state.reason && ['bad-master-key', 'bad-key-file', 'locked'].includes(state.reason)) detail = state.reason;
  else if (store.kind === 'file') {
    const left = await store.state?.().catch(() => null);
    if (left?.unreadable) { detail = 'file-unreadable'; version = String(left.unreadable); }
    else if (o.onePerson && env.BATTUTA_SECRETS_KEY_OLD?.trim() && left && !left.old) detail = 'file-old-done';
    else detail = env.BATTUTA_SECRETS_KEY?.trim() ? 'file-variable' : state.reason === 'no-secret-service' ? 'file-no-service' : 'file';
  }
  return { id: 'secrets', ok: state.ok, required: false, version, detail };
}
