import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { isMain } from './test.ts';

/**
 * What a pull request needs from the CI (.github/workflows/ci.yml): a change of documentation only
 * needs no code check at all (docsOnly). It also says whether the change touches code that depends
 * on the system: any file under SYSTEM_PATHS (where launching processes, files, services and the
 * hooks live, and what decides the build), or any other code file that branches on the system
 * (`process.platform`, `os.platform()`, `os.EOL`, `path.win32`/`path.posix`). Such a change does
 * not start the whole matrix by itself (it kept every other pull request's quick check waiting):
 * the nightly matrix checks it, and the `full-ci` label runs it on the pull request now.
 */
export const SYSTEM_PATHS = ['src/system/', 'src/launcher.ts', 'src/container-', 'scripts/', '.githooks/', '.github/workflows/', 'package.json', 'package-lock.json', '.node-version'];
const SYSTEM_CODE = /\bprocess\.platform\b|\bos\.platform\(|\bplatform\(\)|\bos\.EOL\b|\bpath\.(?:win32|posix)\b/;
const CODE = /\.(?:ts|mts|cts|js|mjs|cjs)$/;

/** The files of the change that depend on the system (empty when none does). */
export function systemFiles(changed: readonly string[], read: (path: string) => string | null): string[] {
  return changed.filter((f) => SYSTEM_PATHS.some((p) => (p.endsWith('/') || p.endsWith('-') ? f.startsWith(p) : f === p))
    || (CODE.test(f) && SYSTEM_CODE.test(read(f) ?? '')));
}

/** Documentation only (docs/ and Markdown files): such a change needs no code check, as on a push to main. */
export const isDoc = (path: string) => path.startsWith('docs/') || path.endsWith('.md');
export const docsOnly = (changed: readonly string[]) => changed.every(isDoc);

// In the CI: the files the pull request changes are those between its merge commit's two parents.
if (isMain(process.argv[1], import.meta.url)) {
  const changed = execFileSync('git', ['diff', '--name-only', '--no-renames', 'HEAD^1', 'HEAD'], { encoding: 'utf8' }).split('\n').filter(Boolean);
  const files = systemFiles(changed, (p) => { try { return readFileSync(p, 'utf8'); } catch { return null; } });
  const code = !docsOnly(changed);
  process.stdout.write(!code ? `Documentation only (${changed.length} files): no code check.\n`
    : files.length ? `This change touches code that depends on the system (${files.slice(0, 10).join(', ')}${files.length > 10 ? ', …' : ''}): the nightly matrix checks it; the «full-ci» label runs it now.\n`
      : `None of the ${changed.length} files changed depends on the system.\n`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `code=${code ? 'true' : 'false'}\n`);
}
