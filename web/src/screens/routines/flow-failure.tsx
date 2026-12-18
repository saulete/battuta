import type { VNode } from 'preact';
import { t } from '../../store.ts';
import { TechDetail } from '../../components/TechDetail.tsx';

type Tr = typeof t.value;

/**
 * Why a step failed, as the engine writes it: a word that says which kind (`exit:`, `timeout:`,
 * `salida:`…) and Python's or Battuta's own text in English. The person reads one plain line by that
 * word; the text as it came stays folded under it, for whoever fixes the flow. An error without that
 * word (an AI step's, already in the person's language) is shown as it is.
 */
const KINDS = ['exit', 'timeout', 'memory', 'salida', 'lee', 'entrada', 'input', 'no-input', 'split', 'place', 'missing', 'outputs', 'limits', 'disk', 'cancelled'] as const;
type Kind = (typeof KINDS)[number];
const TECHNICAL = /^([a-z][a-z-]*): /;

/** `step`: the step's words; `here`, under the step itself, where its words are already above. */
export function failureWords(error: string, step: string | null | 'here', tr: Tr): { line: string; detail: string | null } {
  // A connector's call that may have arrived: the person checks it there before repeating.
  const unsure = /^unsure: ([\w-]{1,40})$/.exec(error);
  if (unsure) return { line: tr('flows.register.failure.unsure', { connector: unsure[1]! }), detail: error };
  const m = TECHNICAL.exec(error);
  if (!m) return { line: error, detail: null };
  const kind = (KINDS as readonly string[]).includes(m[1]!) ? (m[1] as Kind) : 'other';
  const why = tr(`flows.register.failure.why.${kind}`);
  const line = step === 'here' ? tr('flows.register.failure.here', { why }) : step ? tr('flows.register.failure.step', { step, why }) : tr('flows.register.failure.noStep', { why });
  return { line, detail: error };
}

/** The plain line, and the technical text folded under it. */
export function StepFailure({ error, step, run }: { error: string; step: string | null | 'here'; run?: true }): VNode {
  const tr = t.value;
  const { line, detail } = failureWords(error, step, tr);
  return (
    <div class={`fr-failure${run ? ' fr-failure--run' : ''}`}>
      <p class="fr-error">{line}</p>
      {detail ? <TechDetail text={detail} /> : null}
    </div>
  );
}
