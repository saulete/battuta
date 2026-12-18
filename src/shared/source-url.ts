/**
 * The web address of the source code, from `repository` in package.json (for the AGPL's section 13:
 * whoever uses a version over the network can get its source). Read from the field, never fixed: a
 * modified copy that changes it shows its own repository. Accepts npm's forms (an object with
 * `url`, a string, `github:`/`gitlab:`/`bitbucket:` and `owner/repo` shorthands) and ssh or git
 * addresses, which become https; credentials in the address are dropped. Anything else is no link
 * (null).
 */
const SHORTHAND_HOSTS: Record<string, string> = { github: 'github.com', gitlab: 'gitlab.com', bitbucket: 'bitbucket.org' };
/** A path segment as forges write them (`~user` on sourcehut, `%20` on Azure), never `.` or `..`. */
const SEGMENT = /^(?:[\w.~-]|%[0-9A-Fa-f]{2})+$/;

export function sourceUrl(repository: unknown): string | null {
  const raw = typeof repository === 'string' ? repository
    : repository && typeof repository === 'object' && typeof (repository as { url?: unknown }).url === 'string' ? (repository as { url: string }).url
    : null;
  const value = raw?.trim();
  if (!value) return null;
  // A dot segment would be resolved away by the URL parser: `o/../r` is not a repository.
  if (value.split(/[/:]/).some((p) => p === '.' || p === '..')) return null;

  const short = /^(?:(github|gitlab|bitbucket):)?([\w.-]+)\/([\w.-]+)$/.exec(value);
  if (short) return build('https', SHORTHAND_HOSTS[short[1] ?? 'github']!, `${short[2]}/${short[3]}`);

  // scp-like ssh: git@host:owner/repo.git (a port there, `host:2222/…`, is ssh's, not the web's).
  const scp = /^[\w.-]+@([\w.-]+):(?!\/)(?:\d+\/)?(.+)$/.exec(value);
  if (scp) return build('https', scp[1]!, scp[2]!);

  let url: URL;
  try { url = new URL(value.replace(/^git\+/, '')); } catch { return null; }
  if (!url.hostname) return null;
  // The web keeps its own port; ssh's and git's ports are not the web's.
  if (url.protocol === 'https:' || url.protocol === 'http:') return build(url.protocol.slice(0, -1), url.host, url.pathname);
  if (url.protocol === 'ssh:' || url.protocol === 'git:') return build('https', url.hostname, url.pathname);
  return null;
}

function build(scheme: string, host: string, path: string): string | null {
  const parts = path.split('/').filter(Boolean);
  if (!parts.length) return null;
  parts[parts.length - 1] = parts[parts.length - 1]!.replace(/\.git$/, '');
  if (!parts.every((p) => SEGMENT.test(p) && p !== '.' && p !== '..')) return null;
  return `${scheme}://${host}/${parts.join('/')}`;
}
