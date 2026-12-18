import type { VNode } from 'preact';
import { t } from '../store.ts';
import { lineDiff } from '../library.ts';

/**
 * What a change does to a skill's or recipe's instructions, line by line (removed, then added);
 * the diff of the proposal cards and of «Ver qué cambió» of a copy of a kit recipe.
 */
export function SkillDiff({ before, after, label, sameLabel }: { before: string; after: string; label?: string; sameLabel?: string }): VNode {
  const tr = t.value;
  const rows = lineDiff(before, after);
  if (!rows) return <pre class="sk-pre">{after}</pre>;
  const same = rows.every((r) => r.kind === 'same');
  return (
    <pre class="sk-pre sk-diff" aria-label={label ?? tr('library.proposal.diff')}>
      {same ? <span class="meta">{sameLabel ?? tr('library.proposal.sameInstructions')}</span> : rows.map((r, i) => (
        <span key={i} class={`sk-line ${r.kind}`}>{r.kind === 'add' ? '+ ' : r.kind === 'del' ? '- ' : '  '}{r.text}</span>
      ))}
    </pre>
  );
}
