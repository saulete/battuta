import type { VNode } from 'preact';
import type { FlowProposalView } from '../../../../src/shared/api.ts';
import type { Lang } from '../../../../src/shared/i18n/t.ts';
import { t } from '../../store.ts';
import { elapsed, money } from '../../format.ts';

/**
 * «Pasarla a pasos» on a flow's card (plan of Flujos, second part, C5): the AI routine of now beside
 * the flow, with figures that were measured, never estimated. Before the examples are tried there are
 * no figures, only the line that says when they come. «Ahora» is the mean of its own latest runs; «Por
 * pasos» is the trial of the examples of this exact version.
 */
export function FlowSwap({ card, lang }: { card: FlowProposalView; lang: Lang }): VNode | null {
  const tr = t.value;
  const c = card.converts;
  if (!c) return null;
  const trial = card.examples?.trial ?? null;
  const none = tr('flows.swap.none');
  return (
    <section class="flow-card-sec" aria-labelledby={`flow-swap-${card.flow}`}>
      <h3 id={`flow-swap-${card.flow}`} class="flow-card-h">{tr('flows.swap.title')}</h3>
      {trial ? (
        <table class="flow-swap">
          <thead>
            <tr>
              <td />
              <th scope="col">{tr('flows.swap.now', { n: c.runs })}</th>
              <th scope="col" class="flow-swap-new">{tr('flows.swap.steps', { n: trial.total })}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">{tr('flows.swap.cost')}</th>
              <td>{c.costUsd !== null ? money(lang, c.costUsd) : none}</td>
              <td class="flow-swap-new">{trial.costUnknown ? none : money(lang, trial.costUsd)}</td>
            </tr>
            <tr>
              <th scope="row">{tr('flows.swap.time')}</th>
              <td>{c.ms !== null ? elapsed(lang, c.ms) : none}</td>
              <td class="flow-swap-new">{trial.ms !== null ? elapsed(lang, trial.ms) : none}</td>
            </tr>
            <tr>
              <th scope="row">{tr('flows.swap.right')}</th>
              <td>{none}</td>
              <td class="flow-swap-new">{tr('flows.flowCard.trialResult', { passed: trial.passed, total: trial.total })}</td>
            </tr>
          </tbody>
        </table>
      ) : <p class="fv-step-meta">{tr('flows.swap.untried')}</p>}
      <p class="fv-step-meta">{tr(c.paused ? 'flows.swap.afterPaused' : 'flows.swap.after', { name: c.name })}</p>
    </section>
  );
}
