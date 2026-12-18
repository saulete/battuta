import { t } from './store.ts';
import { toolTitle } from './tool-tag.ts';
import { relativeTo } from './format.ts';
import { fileOf, isSubagent, isWebSearch, shortTitle, viewOf, writesNew } from '../../src/shared/tool-view.ts';
import type { SessionSummary } from '../../src/shared/api.ts';

/** What a session is doing now, as a sentence: «Edita src/cart/coupon.ts» (spec 6 En marcha). */
export function doingText(s: Pick<SessionSummary, 'activity' | 'cwd' | 'state'>): string {
  const tr = t.value;
  if (s.state === 'starting') return tr('doing.starting');
  const a = s.activity;
  if (!a) return tr('doing.thinking');
  const v = viewOf(a);
  const d = v.detail ?? {};
  const path = relativeTo(s.cwd, fileOf(v) ?? '');
  switch (v.kind) {
    case 'edit': return tr(writesNew(v) ? 'doing.write' : 'doing.edit', { path });
    case 'read': return tr('doing.read', { path });
    // A short title, never a whole script: the description, else the command's first line.
    case 'execute': return d.description?.trim() ? shortTitle(d.command, d.description) : tr('doing.bash', { command: shortTitle(d.command) });
    case 'search': return tr('doing.search', { pattern: d.pattern ?? '' });
    case 'fetch': return isWebSearch(v) ? tr('doing.webSearch', { query: d.query ?? '' }) : tr('doing.fetch', { url: d.url ?? '' });
    case 'think': if (isSubagent(v)) return tr('doing.agent', { what: d.description ?? '' }); break;
  }
  return tr('doing.tool', { tool: toolTitle(a.name, v.title) });
}
