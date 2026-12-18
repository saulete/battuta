import { t } from '../store.ts';
import { Button } from '../design/primitives.tsx';

/**
 * A proposal the person declined, over a form that holds nothing of theirs: offered with one click,
 * never applied by itself (the same line in a routine's, a recipe's and a skill's draft).
 */
export function OfferProposal({ name, onApply, disabled = false }: { name: string; onApply: () => void; disabled?: boolean }) {
  const tr = t.value;
  const shown = name.trim() || tr('builder.automate.untitled');
  return (
    <p class="meta automate-note automate-offer">
      {tr('builder.automate.offer', { name: shown })}{' '}
      <Button variant="link" disabled={disabled} ariaLabel={tr('builder.automate.offerApplyLabel', { name: shown })} onClick={onApply}>{tr('builder.automate.offerApply')}</Button>
    </p>
  );
}
