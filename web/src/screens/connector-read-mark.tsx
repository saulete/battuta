import { t } from '../store.ts';
import { api, ApiError } from '../api.ts';
import { askConfirm } from '../confirm.ts';
import { showToast } from '../toast.ts';
import { Button } from '../design/primitives.tsx';
import { Chip } from './connectors-chip.tsx';
import type { ConnectorToolView, ConnectorView } from '../../../src/shared/connectors.ts';
import type { Act } from './connector-actions.ts';

/**
 * «Solo lectura» put by the person on a tool whose connector does not say whether it only reads
 * (src/core/connector-reads.ts): it stops asking and a dashboard may read from it. Battuta cannot
 * check it, so putting it asks first and says what it risks; taking it away does not. The click
 * sends back the print of what the screen showed: a tool that changed meanwhile is refused.
 */

type Mark = NonNullable<ConnectorToolView['mark']>;
type Marked = { tool: string; print: string };
type ToMark = Marked & { changed: boolean };

const unmarked = (c: ConnectorView): ToMark[] =>
  c.tools.flatMap((x) => (x.mark && x.mark.state !== 'on' ? [{ tool: x.name, print: x.mark.print, changed: x.mark.state === 'changed' }] : []));

/** Asks before marking, and says first which ones were marked before and are no longer what the person saw. */
function askMark(c: ConnectorView, tools: ToMark[], act: Act): void {
  const tr = t.value;
  const one = tools.length === 1 ? tools[0]!.tool : null;
  const names = (list: ToMark[]) => list.map((x) => x.tool).join(', ');
  const changed = tools.filter((x) => x.changed);
  const body = one ? tr('connectors.marks.bodyOne') : tr('connectors.marks.bodyMany', { list: names(tools) });
  const warning = one ? tr('connectors.marks.changedOne') : tr('connectors.marks.changedMany', { list: names(changed) });
  askConfirm({
    title: one ? tr('connectors.marks.askOne', { tool: one }) : tr('connectors.marks.askMany', { n: tools.length }),
    body: changed.length ? `${warning}\n\n${body}` : body,
    action: tr('connectors.marks.yes'),
    onYes: async () => {
      const r = await act('reads', () => api.connectors.reads(c.name, tools.map(({ tool, print }) => ({ tool, print })), true), 'connectors.marks.done');
      if (r.ok || !(r.error instanceof ApiError) || r.error.status !== 409) return;
      // The tool is no longer the one on screen: the new one is shown, and nothing was marked.
      await act('reads-again', () => api.connectors.view());
      showToast(tr('connectors.marks.stale'));
    },
  });
}

/** Why its tools ask, and all of them at once. Only while none is marked: after that, what was left is the person's choice. */
export function MarkAll({ c, busy, act }: { c: ConnectorView; busy: string | null; act: Act }) {
  const tr = t.value;
  const tools = unmarked(c);
  if (!tools.length || c.tools.some((x) => x.mark?.state === 'on')) return null;
  if (tools.length === 1) return <p class="meta cn-hint">{tr('connectors.marks.one', { tool: tools[0]!.tool })}</p>;
  return (
    <div class="cn-marks">
      <p class="meta cn-hint">{tr('connectors.marks.many', { n: tools.length })}</p>
      <Button size="sm" disabled={busy !== null} onClick={() => askMark(c, tools, act)}>{tr('connectors.marks.all', { n: tools.length })}</Button>
    </div>
  );
}

export function MarkChip({ mark }: { mark: Mark }) {
  const tr = t.value;
  if (mark.state === 'none') return null;
  return <Chip tone={mark.state === 'on' ? 'ok' : 'attn'}>{tr(mark.state === 'on' ? 'connectors.marks.yours' : 'connectors.marks.changed')}</Chip>;
}

export function MarkButton({ c, tool, busy, act }: { c: ConnectorView; tool: ConnectorToolView; busy: string | null; act: Act }) {
  const tr = t.value;
  if (!tool.mark) return null;
  const at: Marked = { tool: tool.name, print: tool.mark.print };
  const on = tool.mark.state === 'on';
  const label = tr(on ? 'connectors.marks.unmark' : 'connectors.marks.mark');
  return (
    <Button
      variant="link"
      size="sm"
      disabled={busy !== null}
      ariaLabel={`${label}: ${tool.name}`}
      onClick={() => { if (on) void act('reads', () => api.connectors.reads(c.name, [at], false), 'connectors.marks.removed'); else askMark(c, [{ ...at, changed: tool.mark!.state === 'changed' }], act); }}
    >{label}</Button>
  );
}
