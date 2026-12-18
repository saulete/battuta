import type { VNode } from 'preact';
import type { AskView } from '../../../src/shared/api.ts';
import { t } from '../store.ts';

/**
 * «1–n contestar»: as many as the longest question in the list has options (1–9 at most); 9 when
 * no question is waiting.
 */
export function answerKeys(asks: readonly Pick<AskView, 'ask' | 'input'>[]): number {
  const options = asks.map((a) =>
    a.ask === 'question' ? ((a.input.questions as { options?: unknown[] }[] | undefined)?.[0]?.options?.length ?? 0) : 0,
  );
  return Math.min(9, Math.max(0, ...options)) || 9;
}

/**
 * The keys of Te toca, in one quiet line under its list (desktop, letters on, something to move
 * through). With no row chosen only J and K act, and it says so: the rest wait for a row.
 */
export function TurnKeyLegend({ maxOption, chosen = true, outputs }: { maxOption: number; chosen?: boolean; outputs?: number }): VNode {
  const tr = t.value;
  // The cases of a routine open beside the list: J and K pass them, a number chooses an output. Nothing to allow or deny.
  if (outputs !== undefined) {
    return (
      <p class="bt-turn-legend ds-meta">
        <span>
          <kbd>J</kbd> <kbd>K</kbd> {tr('keys.move')}
        </span>
        <span>
          <kbd>1</kbd>–<kbd>{Math.max(1, Math.min(9, outputs))}</kbd> {tr('keys.chooseOutput')}
        </span>
      </p>
    );
  }
  if (!chosen) {
    return (
      <p class="bt-turn-legend ds-meta">
        <span>
          <kbd>J</kbd> <kbd>K</kbd> {tr('keys.choose')}
        </span>
      </p>
    );
  }
  return (
    <p class="bt-turn-legend ds-meta">
      <span>
        <kbd>J</kbd> <kbd>K</kbd> {tr('keys.move')}
      </span>
      <span>
        <kbd>A</kbd> {tr('keys.allow')}
      </span>
      <span>
        <kbd>D</kbd> {tr('keys.deny')}
      </span>
      <span>
        <kbd>1</kbd>–<kbd>{maxOption}</kbd> {tr('keys.answer')}
      </span>
      <span>
        <kbd>↵</kbd> {tr('keys.open')}
      </span>
    </p>
  );
}
