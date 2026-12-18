import { t } from '../store.ts';
import { api } from '../api.ts';
import { Button } from '../design/primitives.tsx';
import { Chip } from './connectors-chip.tsx';
import { showToast } from '../toast.ts';
import { projectName } from '../sessions.ts';
import type { ConnectorToolView } from '../../../src/shared/connectors.ts';
import type { Act } from './connector-actions.ts';

/**
 * The «Permitir siempre» rules that answer a tool now, in any mode: the row of a tool that asks would
 * otherwise say «Preguntar» while a project's sessions run it without asking. Each rule says where it
 * was approved, and «Quitar regla» does the same as Ajustes › Permisos, with the same undo.
 */

/** Where a rule applies, in the screen's words: its project, or every one. */
const where = (project: string): string => project ? t.value('connectors.toolAlwaysIn', { project: projectName(project) }) : t.value('connectors.toolAlwaysEverywhere');
const whereInline = (project: string): string => project ? t.value('connectors.toolAlwaysInline', { project: projectName(project) }) : t.value('connectors.toolAlwaysInlineEverywhere');

/** One line for the row: the project, or how many rules there are. */
export function alwaysSummary(always: readonly { project: string }[], inline = false): string {
  if (always.length === 1) return (inline ? whereInline : where)(always[0]!.project);
  return t.value(inline ? 'connectors.toolAlwaysInlineMany' : 'connectors.toolAlwaysMany', { n: always.length });
}

export function ToolRules({ tool, busy, act, withSummary = false }: { tool: ConnectorToolView; busy: string | null; act: Act; withSummary?: boolean }) {
  const tr = t.value;
  const always = tool.always ?? [];
  if (!always.length) return null;
  const drop = async (id: string): Promise<void> => {
    const r = await act(`rule:${id}`, () => api.removeRule(id));
    if (r.ok) showToast(tr('connectors.toolAlwaysRemoved'), async () => { await act(`rule-back:${id}`, () => api.restoreRule(id)); });
  };
  return (
    <span class="cn-always">
      {withSummary && <span class="cn-tool-fixed">{alwaysSummary(always)}</span>}
      {always.map((g) => (
        <Button
          key={g.id}
          variant="link"
          size="sm"
          disabled={busy !== null}
          ariaLabel={`${tr('connectors.toolAlwaysRemove')}: ${tool.name}${g.project ? ` · ${projectName(g.project)}` : ''}`}
          onClick={() => void drop(g.id)}
        >{g.project && always.length > 1 ? tr('connectors.toolAlwaysRemoveIn', { project: projectName(g.project) }) : tr('connectors.toolAlwaysRemove')}</Button>
      ))}
    </span>
  );
}

/** The project's page: how many of a connector's tools are allowed always in this project. */
export function ProjectAlwaysChip({ tools, project }: { tools: readonly ConnectorToolView[]; project: string }) {
  const tr = t.value;
  const here = (g: { project: string }): boolean => g.project === '' || g.project === project;
  const n = tools.filter((x) => (x.always ?? []).some(here)).length;
  if (!n) return null;
  return <Chip tone="ok">{tr(n === 1 ? 'connectors.projectAlwaysOne' : 'connectors.projectAlwaysMany', { n })}</Chip>;
}
