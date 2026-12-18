import { randomUUID } from 'node:crypto';
import { join, normalize, sep } from 'node:path';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../system/store.ts';

/** The rclone path of `rel` inside a connection's remote; `..` cannot climb out. */
export function remotePath(remote: string, rel = ''): string {
  const clean = rel.replace(/^[\\/]+/, '');
  if (clean.split(/[\\/]/).includes('..')) throw new Error('connected folders: a remote path cannot contain ".."');
  if (!clean) return remote;
  if (/^[^/\\]+:/.test(remote)) {
    const base = remote.replace(/[\\/]+$/, '');
    return base.endsWith(':') ? `${base}${clean}` : `${base}/${clean}`;
  }
  return join(remote, clean);
}

/** One connected folder: a name to show, a remote (rclone path) and when it was added. */
const Connection = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(80),
  remote: z.string().min(1),
  createdAt: z.number(),
});
export type Connection = z.infer<typeof Connection>;

/** Validated one by one on load: one broken connection does not take the others with it. */
const File = z.object({ version: z.literal(1), connections: z.array(z.unknown()) });

/**
 * The connections of the single-user app: the remote is the truth;
 * Battuta only keeps a disposable cache under `BATTUTA_HOME/connected/<id>/`. It never creates a folder
 * in a project; that is an explicit «Traer al proyecto».
 */
export class ConnectedFolders {
  private connections: Connection[] = [];
  private readonly file: string;
  private readonly root: string;
  private saving: Promise<void> = Promise.resolve();

  constructor(home: string) {
    this.file = join(home, 'connected.json');
    this.root = join(home, 'connected');
  }

  async load(): Promise<void> {
    const raw = await readJson(this.file, File, () => ({ version: 1 as const, connections: [] }));
    this.connections = [];
    for (const item of raw.connections) {
      const parsed = Connection.safeParse(item);
      if (parsed.success) this.connections.push(parsed.data);
      else console.error('connected.json: skipped a connection that is not valid');
    }
  }

  all(): Connection[] {
    return this.connections.map((c) => ({ ...c }));
  }

  get(id: string): Connection | undefined {
    const c = this.connections.find((x) => x.id === id);
    return c ? { ...c } : undefined;
  }

  /** Adds a connection; the id is Battuta's. The remote is an rclone path (`drive:Clientes`) or a local path. */
  async add(input: { name: string; remote: string }): Promise<Connection> {
    const name = input.name.trim();
    const remote = input.remote.trim();
    if (!name || name.length > 80) throw new Error('connected folders: the name is empty or too long');
    if (!remote || remote.startsWith('-')) throw new Error('connected folders: the remote is empty or looks like a flag');
    const connection: Connection = { id: randomUUID(), name, remote, createdAt: Date.now() };
    this.connections.push(connection);
    await this.persist();
    return { ...connection };
  }

  async remove(id: string): Promise<boolean> {
    const before = this.connections.length;
    this.connections = this.connections.filter((c) => c.id !== id);
    if (this.connections.length === before) return false;
    await this.persist();
    return true;
  }

  /** Where the disposable copy of this connection lives; always inside BATTUTA_HOME. */
  cacheDir(id: string): string {
    if (!this.connections.some((c) => c.id === id)) throw new Error('connected folders: unknown connection');
    return join(this.root, id);
  }

  /** A file inside the cache; `..` or an absolute path cannot escape it. */
  cachePath(id: string, rel: string): string {
    const base = this.cacheDir(id);
    const p = normalize(join(base, rel));
    if (p !== base && !p.startsWith(base + sep)) throw new Error('connected folders: a cache path escaped its folder');
    return p;
  }

  flush(): Promise<void> {
    return this.saving;
  }

  private persist(): Promise<void> {
    const data = { version: 1 as const, connections: this.connections };
    const write = this.saving.then(() => writeJsonAtomic(this.file, data));
    this.saving = write.catch((e: unknown) => console.error('connected.json:', e));
    return write;
  }
}
