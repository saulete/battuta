import { useEffect, useState } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { api } from '../api.ts';
import { dayTime, scheduleText } from '../routines.ts';
import { appState, t } from '../store.ts';

/** What a run spends: an order nothing; the assistant each time; a flow, only in its AI steps. */
export type RunSpend = 'ai' | 'script' | 'flow-ai' | 'flow-code';

const SPEND: Record<RunSpend, Key> = { ai: 'routines.facts.aiYes', script: 'routines.facts.aiNo', 'flow-ai': 'routines.facts.aiFlow', 'flow-code': 'routines.facts.aiFlowNo' };

/** The next runs of a schedule, worked out on the server's clock; null with none, or while they are read. */
export function useNextRuns(schedule: string | null): number[] | null {
  const [next, setNext] = useState<number[] | null>(null);
  useEffect(() => {
    if (!schedule) { setNext(null); return; }
    let gone = false;
    void api.routinePreview(schedule).then((p) => { if (!gone) setNext(p.valid ? p.next : null); }, () => { if (!gone) setNext(null); });
    return () => { gone = true; };
  }, [schedule]);
  return next;
}

const Fact = ({ name, children }: { name: Key; children: ComponentChildren }) => (
  <div class="rt-fact"><dt class="meta">{t.value(name)}</dt><dd>{children}</dd></div>
);

/** That it only runs with Battuta running, and what happens to a run missed meanwhile; also on a proposal's card. */
export const offText = (missed: 'once' | 'skip' | undefined): string =>
  `${t.value('routines.facts.onlyRunning')} ${t.value(missed === 'skip' ? 'routines.facts.offSkip' : 'routines.facts.offOnce')}`;

/** Whether each run spends AI, and that it only runs with Battuta running: rows of a `rt-facts` list. */
export function RunCostFacts({ spends, missed }: { spends: RunSpend; missed: 'once' | 'skip' }): VNode {
  const tr = t.value;
  return (
    <>
      <Fact name="routines.facts.ai">{tr(SPEND[spends])}</Fact>
      <Fact name="routines.missed">{offText(missed)}</Fact>
    </>
  );
}

/**
 * What a person needs to know before creating something that runs by itself: when it runs and its
 * next time, whether it spends AI, that it only runs with Battuta running, and how to try it once.
 */
export function RunFacts({ schedule, spends, missed, tryIt }: { schedule: string | null; spends: RunSpend; missed: 'once' | 'skip'; tryIt: ComponentChildren }): VNode {
  const tr = t.value;
  const next = useNextRuns(schedule)?.[0];
  const when = schedule ? scheduleText(schedule, tr) : '—';
  return (
    <dl class="rt-facts">
      <Fact name="routines.when">{next ? tr('routines.nextAt', { when, next: dayTime(appState.value?.lang ?? 'es', next) }) : when}</Fact>
      <RunCostFacts spends={spends} missed={missed} />
      <Fact name="routines.facts.try">{tryIt}</Fact>
    </dl>
  );
}
