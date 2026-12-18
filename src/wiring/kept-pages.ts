import type { KeptPage } from '../core/pages/index.ts';
import { isPagePath } from '../shared/pages/types.ts';
import { readPlainBytes } from '../system/deliverable-files.ts';
import { MAX_FILE } from '../system/history.ts';
import type { createRecords } from './records.ts';

/**
 * This person's delivered pages (create_page { open }, `battuta page-refresh`): the newest showing of
 * each, with the ids of the earlier ones. Only their own register: never another person's page.
 */
export function keptPagesOf(deliverables: Awaited<ReturnType<typeof createRecords>>['deliverables']): () => Promise<KeptPage[]> {
  return async () => {
    const byPath = new Map<string, KeptPage>();
    for (const r of [...deliverables.marked()].sort((a, b) => b.at - a.at)) {
      if (!isPagePath(r.path)) continue;
      const known = byPath.get(r.path);
      if (known) { known.earlier!.push(r.id); continue; }
      const at = r.copy ? deliverables.copyPath(r) : null;
      if (!r.copy || !at) continue;
      byPath.set(r.path, { id: r.id, earlier: [], path: r.path, cwd: r.cwd, projectPath: r.projectPath, caption: r.caption, read: async () => readPlainBytes(at, MAX_FILE) });
    }
    return [...byPath.values()];
  };
}
