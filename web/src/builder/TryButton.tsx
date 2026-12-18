import { t } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import type { TryBlock } from './draft-rules.ts';

/** The reason «Probar» cannot go, in words: the same for a routine, a recipe and a skill. */
export function tryWords(b: TryBlock | null): string {
  const tr = t.value;
  if (!b) return '';
  switch (b.why) {
    case 'sends': return tr('builder.trySends');
    case 'not-applied': return tr('builder.tryNotApplied');
    case 'no-command': return tr('builder.tryNoCommand');
    case 'problems': return b.problems.join(' ');
    case 'missing': return tr('recipes.missing', { list: b.list.join(', ') });
    case 'task': return tr('builder.automate.taskRequired');
    case 'assistant': return tr('builder.automate.noAssistant');
    case 'unready': return tr('builder.piece.runUnready', { assistant: b.assistant });
    case 'live': return tr('builder.trial.oneLive');
    case 'locked': return tr('builder.routine.locked');
    case 'archived': return tr('builder.automate.archived');
  }
}

/**
 * «Probar» of any draft: off with its reason while the form cannot be tried, but still pressed: the
 * click marks what is missing and takes the focus to the first one (`aria-disabled` keeps it
 * reachable). The reason is in its tooltip and in the note under the actions.
 */
export function TryButton({ block, busy, onTry }: { block: TryBlock | null; busy: boolean; onTry: () => void }) {
  const tr = t.value;
  const why = tryWords(block);
  return (
    <Button size="sm" disabled={busy} ariaDisabled={!!why}
      ariaDescribedby="automate-try-note"
      tip={why || tr('builder.trial.tryHint')} onClick={onTry}>{tr('builder.trial.try')}</Button>
  );
}

/** The line under the actions: why «Probar» cannot go, or what a trial costs. */
export function TryNote({ block }: { block: TryBlock | null }) {
  return <span id="automate-try-note" class="meta tiny">{tryWords(block) || t.value('routines.new.tryCost')}</span>;
}
