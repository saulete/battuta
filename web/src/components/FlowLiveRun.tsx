import { useEffect, useId, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { FlowCardStep, FlowRegisterRun, FlowRegisterRunDetail, FlowRegisterStep, FlowRoutineView } from '../../../src/shared/api.ts';
import { api } from '../api.ts';
import { t } from '../store.ts';
import { LIVE_POLL_FAILURES, LIVE_POLL_MS } from '../live-poll.ts';
import { StatusBadge } from '../design/primitives.tsx';
import { FlowSteps, type FlowLive, type FlowStepLive } from './FlowSteps.tsx';

/**
 * A run that is going (P9b's register), drawn as the flow's own column: each step says how many of
 * the run's cases are in it, and the screen goes to the step that is running when the panel opens,
 * following it only while the person has not moved. The register is read again every few seconds
 * while it goes; there is no push from the server yet (debt).
 */

/** The newest attempt of one step in one case: a step cut by a restart leaves its old attempt behind. */
function latest(steps: FlowRegisterStep[], id: string): FlowRegisterStep | null {
  let out: FlowRegisterStep | null = null;
  for (const s of steps) if (s.step === id && (!out || s.attempt >= out.attempt)) out = s;
  return out;
}

/** How many cases of the run are in each step now, from the register. */
export function liveOf(detail: FlowRegisterRunDetail, flow: FlowCardStep[]): FlowLive {
  const total = Math.max(detail.casesTotal, detail.cases.length);
  const runScope = new Set(flow.filter((s) => s.perRun).map((s) => s.id));
  const steps: Record<string, FlowStepLive> = {};
  for (const s of flow) {
    steps[s.id] = runScope.has(s.id)
      ? { done: 0, running: 0, waiting: 0, failed: 0, skipped: 0, pending: 0, run: 'pending' }
      : { done: 0, running: 0, waiting: 0, failed: 0, skipped: 0, pending: total };
  }
  for (const c of detail.cases) {
    for (const s of flow) {
      if (runScope.has(s.id)) continue;
      const attempt = latest(c.steps, s.id);
      if (!attempt) continue;
      const item = steps[s.id]!;
      item.pending = Math.max(0, item.pending - 1);
      if (attempt.status === 'ok') {
        if (s.kind === 'approval' && c.status === 'waiting') item.waiting++;
        else item.done++;
      } else if (attempt.status === 'running') item.running++;
      else if (attempt.status === 'failed' || attempt.status === 'failed-continue') item.failed++;
      else item.skipped++;
    }
  }
  for (const s of flow) {
    if (!runScope.has(s.id)) continue;
    const attempt = latest(detail.steps, s.id);
    const item = steps[s.id]!;
    if (attempt?.status === 'ok') item.run = 'done';
    else if (attempt?.status === 'running') item.run = 'running';
    else if (attempt?.status === 'failed') item.run = 'failed';
    else item.run = 'pending';
  }
  return { status: detail.status, steps, total };
}

/** How many cases of the run have ended, well or not: waiting for a person is still on its way. */
function finishedOf(detail: FlowRegisterRunDetail): number {
  return detail.cases.filter((c) => c.status !== 'running' && c.status !== 'deferred').length;
}

export function FlowLiveRun({ routineId, run, onEnded }: {
  routineId: string;
  run: FlowRegisterRun;
  onEnded?: () => void;
}): VNode {
  const id = useId();
  const tr = t.value;
  const [flow, setFlow] = useState<FlowRoutineView | null>(null);
  const [detail, setDetail] = useState<FlowRegisterRunDetail | null>(null);
  const [failed, setFailed] = useState(false);
  const ended = useRef(onEnded);
  ended.current = onEnded;

  useEffect(() => {
    let on = true;
    setFailed(false);
    void api.flowRoutine(routineId).then(
      (v) => { if (on) setFlow(v); },
      () => { if (on) setFailed(true); },
    );
    return () => { on = false; };
  }, [routineId]);

  // While it goes, the register is read again every few seconds; when it ends, the list is asked to
  // read the final counts once and no timer is left behind. A hidden tab pauses, and a few failures
  // in a row stop the reads instead of retrying every few seconds for ever.
  useEffect(() => {
    let on = true;
    let busy = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let failures = 0;
    let last: string | null = null;
    let status: FlowRegisterRunDetail['status'] | null = null;
    const clear = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    const schedule = () => {
      clear();
      if (!on || document.hidden || failures >= LIVE_POLL_FAILURES) return;
      timer = setTimeout(() => void read(), LIVE_POLL_MS);
    };
    const read = async () => {
      clear();
      if (!on || document.hidden || busy) return;
      busy = true;
      try {
        const next = await api.flowRun(routineId, run.id);
        if (!on) return;
        failures = 0;
        setDetail(next);
        setFailed(false);
        status = next.status;
        if (next.status === 'running') schedule();
        else if (last !== next.status) {
          last = next.status;
          ended.current?.();
        }
      } catch {
        if (!on) return;
        failures++;
        setFailed(true);
        schedule();
      } finally {
        busy = false;
      }
    };
    const onVisible = () => {
      if (document.hidden) clear();
      else if (failures < LIVE_POLL_FAILURES && (status === null || status === 'running')) void read();
    };
    document.addEventListener('visibilitychange', onVisible);
    void read();
    return () => {
      on = false;
      clear();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [routineId, run.id]);

  if (failed) return <p class="fv-step-meta" role="alert">{tr('flows.live.loadFailed')}</p>;
  if (!flow || !detail) return <p class="fv-step-meta" role="status">{tr('flows.live.loading')}</p>;
  const live = liveOf(detail, flow.steps);
  const tone = detail.status === 'running' ? 'accent' : detail.status === 'stopped' ? 'amber' : 'green';
  return (
    <section class="fv-live" aria-labelledby={id}>
      <div class="fv-live-head">
        <h3 id={id} class="fv-live-title">{tr('flows.live.title')}</h3>
        <StatusBadge tone={tone}>{tr(detail.status === 'running' ? 'flows.register.running' : detail.status === 'stopped' ? 'flows.register.stopped' : 'flows.register.done')}</StatusBadge>
        <span class="fv-step-meta">{tr('flows.live.progress', { done: finishedOf(detail), total: live.total })}</span>
      </div>
      <FlowSteps steps={flow.steps} noun={flow.noun} live={live} variant="inline" />
      {detail.status === 'running' && <p class="fv-step-meta">{tr('flows.live.refresh')}</p>}
    </section>
  );
}
