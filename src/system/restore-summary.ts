import { lstat, readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import type { StagedCopy } from './backup-read.ts';
import type { RestoreSummaryView } from '../core/restore.ts';
import type { KeyFiles, KeyRules } from '../core/key-destinations.ts';
import { partNamed, partsOf } from './restore-apply.ts';
import { readTextFile } from './store.ts';

/**
 * What a checked copy brings and what it would replace: counts only, never content. Read
 * from the staged copy and from the data folder as it is now.
 */
const countIn = async (file: string, field: string): Promise<number> => {
  try {
    const v = (JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>)[field];
    return Array.isArray(v) ? v.length : 0;
  } catch { return 0; }
};

const storesOf = async (data: string) => ({
  projects: await countIn(join(data, 'projects.json'), 'projects'),
  sessions: await countIn(join(data, 'sessions.json'), 'sessions'),
  routines: await countIn(join(data, 'routines.json'), 'routines'),
  deliverables: await countIn(join(data, 'deliverables.json'), 'items'),
});

export async function summarizeStaged(s: StagedCopy, o: { dataHome: string; claudeHome: string; withSettings: boolean; keyRules: KeyRules; mayLook?: (projectPath: string) => Promise<boolean> }): Promise<RestoreSummaryView> {
  const names = s.manifest.files.map((f) => f.name);
  const conversations = { total: 0, toWrite: 0, existing: 0, noProject: 0 };
  for (const c of s.manifest.claude) {
    conversations.total++;
    const there = typeof c.projectPath === 'string' && isAbsolute(c.projectPath) && (!o.mayLook || await o.mayLook(c.projectPath)) && await lstat(c.projectPath).then((x) => x.isDirectory(), () => false);
    if (!there) { conversations.noProject++; continue; }
    const parts = c.name.split('/');
    if (await lstat(join(o.claudeHome, 'projects', parts[2] ?? '', parts[3] ?? '')).then(() => true, () => false)) conversations.existing++;
    else conversations.toWrite++;
  }
  // The connections that will need their key again, by the same rules the restore holds them with.
  const parts = await partsOf(join(s.dir, 'data'), o.withSettings);
  const text = (dir: string, f: string) => readTextFile(join(dir, f)).catch(() => '');
  const before: KeyFiles = {};
  const after: KeyFiles = {};
  for (const f of o.keyRules.files) {
    before[f] = await text(o.dataHome, f);
    const part = partNamed(parts, f);
    after[f] = part ? await text(join(s.dir, 'data'), part) : before[f];
  }
  return {
    copyAt: s.meta.createdAt, battutaVersion: s.meta.battutaVersion, bytes: s.bytes,
    brings: { ...(await storesOf(join(s.dir, 'data'))), libraryFiles: names.filter((n) => n.startsWith('data/library/')).length, historyFiles: names.filter((n) => n.startsWith('data/history/')).length },
    now: await storesOf(o.dataHome),
    conversations,
    notIncluded: Array.isArray(s.manifest.notIncluded) ? s.manifest.notIncluded.filter((x) => typeof x === 'string').slice(0, 10) : [],
    keys: o.keyRules.moved(before, after).again,
  };
}
