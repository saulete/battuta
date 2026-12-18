import { t } from '../store.ts';
import { api } from '../api.ts';
import { askConfirm } from '../confirm.ts';
import { showToast } from '../toast.ts';
import type { ConnectorView, ConnectorToolView } from '../../../src/shared/connectors.ts';
import type { Act } from './connector-actions.ts';

/**
 * «Quitar conector», never just «Quitar»: the same word as removing a rule would delete the whole
 * connector, its key and everything it was allowed to do. The question says what is lost in words —
 * the key cannot be recovered — and offers the quiet way out, turning it off in every project,
 * which deletes nothing. After it, «Deshacer» brings back the definition, its permissions, its
 * projects and its rules; not the key, which was deleted as the question said.
 */

/** How many «Permitir siempre» rules it has: each tool's, and the one of «Permitir todo». */
export const rulesOf = (c: ConnectorView): number =>
  (c.tools ?? []).reduce((n, tool: ConnectorToolView) => n + (tool.always?.length ?? 0), 0) + (c.mode === 'all' ? 1 : 0);

/** Where it was on, from the rule's own words: every project, some, or none. */
function whereText(c: ConnectorView): string {
  const tr = t.value;
  const scope = c.scope;
  if (!scope) return tr('connectors.removeWhereNone');
  if (scope.all) return tr('connectors.removeWhereAll');
  const n = scope.projects.length;
  if (!n) return tr('connectors.removeWhereNone');
  return tr(n === 1 ? 'connectors.removeWhereOne' : 'connectors.removeWhereMany', { n });
}

function rulesText(n: number): string {
  const tr = t.value;
  if (!n) return tr('connectors.removeRulesNone');
  return tr(n === 1 ? 'connectors.removeRulesOne' : 'connectors.removeRulesMany', { n });
}

/** The question, in one body: what goes, the key that cannot be recovered, its rules and its projects. */
export function removeBody(c: ConnectorView): string {
  const tr = t.value;
  const hasKey = c.auth === 'key' || (c.keys ?? []).some((k) => k.set);
  return [
    tr('connectors.removeBody'),
    ...(hasKey ? [tr('connectors.removeKeys')] : []),
    ...(c.auth === 'oauth' ? [tr('connectors.removeAccount')] : []),
    tr('connectors.removeRules', { rules: rulesText(rulesOf(c)) }),
    tr('connectors.removeWhere', { where: whereText(c) }),
  ].join('\n\n');
}

export function removeConnector(o: { c: ConnectorView; title: string; act: Act; onBack: () => void }): void {
  const tr = t.value;
  const { c, act, onBack, title } = o;
  // Turning it off everywhere deletes nothing: where it was on is kept with the toast, to put it back.
  const was = c.scope;
  const off = async (): Promise<void> => {
    const r = await act('off', () => api.connectors.edit(c.name, { off: true }));
    if (!r.ok) return;
    onBack();
    if (was) showToast(tr('connectors.removeOffDone'), async () => { await act('undo-off', () => api.connectors.edit(c.name, { scope: was })); });
  };
  askConfirm({
    title: tr('connectors.removeTitle', { name: title }),
    body: removeBody(c),
    action: tr('connectors.removeAction'),
    ...(was ? { alternative: { label: tr('connectors.removeOff'), run: off } } : {}),
    danger: true,
    onYes: async () => {
      const r = await act('remove', () => api.connectors.remove(c.name));
      if (!r.ok) return;
      onBack();
      const undo = (r.result as { undo?: string } | undefined)?.undo;
      showToast(tr('connectors.removed'), undo ? async () => { await act('undo-remove', () => api.connectors.undoRemove(undo)); } : undefined);
    },
  });
}
