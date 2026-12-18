/**
 * A project's repository trusted as its person would with «Confiar en este repositorio»:
 * Battuta makes no git write in a repository its person does not trust. For tests whose repository
 * was made by hand (not with «Iniciar git» or «Clonar», which are born trusted).
 */
export async function trustProjectRepo(
  post: (path: string, body?: unknown) => Promise<Response>,
  get: <T>(path: string) => Promise<T>,
  projectPath: string,
): Promise<void> {
  const s = await get<{ trusted: boolean; fingerprint?: string }>(`/api/routines/repo-trust/state?path=${encodeURIComponent(projectPath)}`);
  if (s.trusted) return;
  if (!s.fingerprint) throw new Error(`no fingerprint to trust for ${projectPath}`);
  const r = await post('/api/routines/repo-trust', { projectPath, fingerprint: s.fingerprint });
  if (r.status !== 204) throw new Error(`could not trust ${projectPath}: ${r.status} ${await r.text()}`);
}

/** The same for a test that holds the app itself: it signs in with the app's token and adds the project. */
export async function trustProjectRepoIn(app: { port: number; token: string }, projectPath: string): Promise<void> {
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  await post('/api/projects', { path: projectPath });
  await trustProjectRepo(post, get, projectPath);
}
