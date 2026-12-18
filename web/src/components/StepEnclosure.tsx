import type { VNode } from 'preact';
import { t } from '../store.ts';
import { Checkbox, Field } from '../design/primitives.tsx';
import type { StepEnclosureView } from '../../../src/shared/api.ts';
import './step-enclosure.css';

/**
 * Whether the routines' code steps run enclosed on this computer, in words
 * (plan of Flujos, §3, «Lo que dice la ficha»). Enclosed fully: what they see. Enclosed in part
 * (macOS): that they can see settings of the person's other programs, where keys may be. Not
 * enclosed (Windows, Linux without bubblewrap): that they run loose, as an AI routine, reading and
 * writing wherever the person can, with how to enclose them on Linux. On a Battuta several people
 * share (`steps.shared`), that the box is for everyone and whoever creates it decides. With `confirm`
 * (accepting a routine where they are not enclosed fully, or one whose code goes out to the private
 * network where several people share Battuta) the box of that case, never checked beforehand; with `lost`, that this computer no longer encloses what was accepted enclosed.
 * `cases`: the cases' name in the routine's words («las facturas»); without it, the computer's state
 * in general (Estado).
 */
export function StepEnclosureNotice({ steps, cases, lost = false, confirm, online = false, sharedOnline = false }: {
  steps: StepEnclosureView & { shared?: boolean };
  /** A code step of the flow goes out to the internet: said, and on a Mac in the box's own words. */
  online?: boolean;
  /** Several people share Battuta and a code step may reach the private network: even enclosed fully, the box (the warning is the card's). */
  sharedOnline?: boolean;
  cases?: string;
  lost?: boolean;
  confirm?: { checked: boolean; onChange: (checked: boolean) => void };
}): VNode {
  const tr = t.value;
  const said = cases ? tr(online ? 'flows.enclosure.enclosedOnline' : 'flows.enclosure.enclosed', { cases }) : tr('flows.enclosure.enclosedHere');
  if (steps.coverage === 'full' && !(confirm && sharedOnline)) return <p class="meta ds-meta">{said}</p>;
  if (steps.coverage === 'full') {
    return (
      <div role="note">
        <p class="meta ds-meta">{said}</p>
        <Field inline label={tr('flows.enclosure.confirmSharedOnline')}>
          <Checkbox checked={confirm!.checked} onChange={(e) => confirm!.onChange((e.target as HTMLInputElement).checked)} />
        </Field>
      </div>
    );
  }
  const partial = steps.coverage === 'partial';
  return (
    <div role="note">
      {lost && !partial && <p><strong>{tr('flows.enclosure.lost')}</strong></p>}
      <p class="meta ds-meta">
        {tr(partial ? (online ? 'flows.enclosure.partialOnline' : 'flows.enclosure.partial') : 'flows.enclosure.unenclosed')}
        {confirm ? ` ${tr('flows.enclosure.onlyIfTrusted')}` : ''}
        {steps.install === 'bubblewrap' ? ` ${tr('flows.enclosure.install')}` : ''}
      </p>
      {steps.shared && <p class="meta ds-meta"><strong>{tr('flows.enclosure.shared')}</strong></p>}
      {partial && (
        <details class="se-what">
          <summary>{tr('flows.enclosure.whatTitle')}</summary>
          <p class="meta ds-meta">{tr(online ? 'flows.enclosure.whatPartialOnline' : 'flows.enclosure.whatPartial')}</p>
        </details>
      )}
      {confirm && (
        <Field inline label={tr(partial ? (online ? 'flows.enclosure.confirmPartialOnline' : 'flows.enclosure.confirmPartial') : 'flows.enclosure.confirm')}>
          <Checkbox checked={confirm.checked} onChange={(e) => confirm.onChange((e.target as HTMLInputElement).checked)} />
        </Field>
      )}
    </div>
  );
}
