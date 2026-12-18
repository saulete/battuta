/**
 * The demo never runs as the person who builds it: its home folder is always a
 * made-up one inside the demo folder, and its environment is a short list of what a program needs
 * (PATH, language, terminal) plus Battuta's own settings, never the person's tokens, git identity,
 * ssh agent or tool config. Without --fresh, a stand-in `gh` signed in to a made-up account lists
 * made-up repos (Estado in green, «Clonar» with a list); with --fresh, gh is signed out and git
 * has no author, as on a new computer.
 */
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { SECRETS_STORE } from '../src/system/secrets.ts';
import { isSecretVar } from '../src/system/exec.ts';

/** Who signs the demo's commits and who its stand-in gh is signed in as: made up. */
export const DEMO_AUTHOR = { name: 'Ana Demo', email: 'ana@example.com' };
export const DEMO_GH_USER = 'ana-demo';
/** On a host that never resolves (.invalid): a «Clonar» in the demo sends nothing anywhere. */
const repoList = (names: string[]) => names.map((name) => ({ nameWithOwner: `${DEMO_GH_USER}/${name}`, url: `https://git.example.invalid/${DEMO_GH_USER}/${name}.git` }));
export const DEMO_GH_REPOS = repoList(['tienda', 'app-reservas', 'api-pagos', 'blog', 'landing-otono', 'charla-meetup', 'recetas', 'dotfiles']);
/** The same repos in the demo built in English (`demo.ts build --lang en`). */
export const DEMO_GH_REPOS_EN = repoList(['shop', 'booking-app', 'payments-api', 'blog', 'autumn-landing', 'meetup-talk', 'recipes', 'dotfiles']);
/** Providers in the demo: made-up keys from the environment. Their public model lists are real. */
export const DEMO_PROVIDER_KEYS = { BATTUTA_SECRET_PROVIDER_OLLAMA_CLOUD: 'demo-not-a-key-ab12', BATTUTA_SECRET_PROVIDER_OPENROUTER: 'demo-not-a-key-cd34' };

/**
 * What passes from the caller: what programs need to run and Battuta's own settings, nothing else.
 * On Linux, also where the desktop session is: the display and the session bus, without
 * which «Abrir» (xdg-open) opens nothing. They name a socket of the session, not the person's data.
 * XDG_RUNTIME_DIR also holds the gpg-agent's and the keyring's sockets:
 * harmless here, as the demo runs nothing that uses them (no signing, the variables-only secrets
 * store, a git without credential helper).
 */
const KEPT = /^(PATH|LANG|LC_\w+|TERM|COLORTERM|TMPDIR|SHELL|CLAUDE_CONFIG_DIR|BATTUTA_\w+|DISPLAY|WAYLAND_DISPLAY|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS)$/;

/**
 * The environment of the demo (its server and the git that builds its repos), from `base`: only
 * the kept variables (never a BATTUTA_SECRET_* of the caller), then a made-up HOME, no system git
 * config (its credential helper would reach the real keychain), the made-up provider keys and the
 * variables-only secrets store (a key typed in the demo's Ajustes never reaches the real
 * keychain; whatever the caller set).
 */
export function demoServerEnv(base: Record<string, string | undefined>, o: { userHome: string; fakeBin: string | null; fresh: boolean }): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(base)) if (KEPT.test(k) && !isSecretVar(k) && v !== undefined) out[k] = v;
  Object.assign(out, { HOME: o.userHome, GIT_CONFIG_NOSYSTEM: '1', [SECRETS_STORE]: 'env' }, DEMO_PROVIDER_KEYS);
  if (o.fakeBin) out.PATH = [o.fakeBin, base.PATH ?? ''].filter(Boolean).join(delimiter);
  // A plain bash, as on a new computer.
  if (o.fresh) Object.assign(out, { SHELL: '/bin/bash', BASH_SILENCE_DEPRECATION_WARNING: '1' });
  return out;
}

/**
 * The made-up home folder: a plain prompt for bash and zsh, no credential helper and a made-up git
 * author; with --fresh, no author and git told not to guess one (it would take the computer's
 * user name and host), so a commit fails as on a new computer.
 */
export async function writeDemoHome(userHome: string, o: { fresh: boolean }): Promise<void> {
  await mkdir(userHome, { recursive: true });
  await writeFile(join(userHome, '.bash_profile'), "PS1='\\W $ '\n");
  await writeFile(join(userHome, '.zshrc'), "PROMPT='%1~ $ '\n");
  const user = o.fresh ? '[user]\n\tuseConfigOnly = true\n' : `[user]\n\tname = ${DEMO_AUTHOR.name}\n\temail = ${DEMO_AUTHOR.email}\n`;
  await writeFile(join(userHome, '.gitconfig'), `${user}[credential]\n\thelper =\n[commit]\n\tgpgsign = false\n[init]\n\tdefaultBranch = main\n`);
}

/** A word for /bin/sh, in single quotes. */
const shWord = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * A stand-in `gh` in `dir`: a /bin/sh wrapper (a node path with a space would break a shebang)
 * that runs `gh.js`. It answers `--version`, `auth status` signed in to the made-up account and
 * `repo list … --json <fields>` with the made-up repos, the commands Battuta's checks and «Clonar»
 * run. Anything else fails, `gh api` too on purpose: the protection of main then shows as unknown,
 * as with gh offline. `lang` picks the repos' names, as the demo's world. Returns `dir`.
 */
export async function writeFakeGh(dir: string, lang: 'es' | 'en' = 'es'): Promise<string> {
  await mkdir(dir, { recursive: true });
  const js = `const a = process.argv.slice(2);
const repos = ${JSON.stringify(lang === 'en' ? DEMO_GH_REPOS_EN : DEMO_GH_REPOS)};
if (a[0] === '--version') console.log('gh version 2.88.1 (demo)\\nhttps://github.com/cli/cli/releases/tag/v2.88.1');
else if (a[0] === 'auth' && a[1] === 'status') console.log('github.com\\n  \\u2713 Logged in to github.com account ${DEMO_GH_USER} (demo)');
else if (a[0] === 'repo' && a[1] === 'list' && a.includes('--json')) {
  const fields = String(a[a.indexOf('--json') + 1] ?? '').split(',');
  console.log(JSON.stringify(repos.map((r) => Object.fromEntries(fields.map((f) => [f, r[f] ?? null])))));
} else { console.error('gh (demo): only --version, auth status and repo list here'); process.exit(1); }
`;
  await writeFile(join(dir, 'gh.js'), js);
  const file = join(dir, 'gh');
  await writeFile(file, `#!/bin/sh\nexec ${shWord(process.execPath)} ${shWord(join(dir, 'gh.js'))} "$@"\n`);
  await chmod(file, 0o755);
  return dir;
}
