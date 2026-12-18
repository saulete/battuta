import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { SessionSummary } from '../../../src/shared/api.ts';
import { shortTitle } from '../../../src/shared/tool-view.ts';
import { api } from '../api.ts';
import { BannerBar, Button } from '../design/primitives.tsx';
import { t } from '../store.ts';
import { stopOrphan } from './SessionActions.tsx';

/** «Acabando fuera de Battuta»: wait for it (read only meanwhile), or stop it and resume here. */
export function OrphanStrip({ s }: { s: SessionSummary }): VNode {
  const tr = t.value;
  const [waiting, setWaiting] = useState(false);
  return (
    <BannerBar
      tone="amber"
      icon="alert"
      class="bt-orphan-strip"
      action={
        <div class="bt-turn-actions">
          {!waiting ? (
            <Button variant="primary" size="sm" onClick={() => setWaiting(true)}>
              {tr('life.waitForIt')}
            </Button>
          ) : null}
          <Button size="sm" onClick={() => stopOrphan(s)}>
            {tr('life.stopAndResumeMenu')}
          </Button>
        </div>
      }
    >
      <strong>{tr(waiting ? 'life.orphanTitleWaiting' : 'life.orphanTitle')}</strong> ·{' '}
      {tr(waiting ? 'life.orphanWaitingText' : 'life.orphanText')}
    </BannerBar>
  );
}

/**
 * A turn cut by a restart (or by turning bypass off, a prepared restart, a close): why, the message
 * it cut, and what else went with it, its background tasks and its own scheduled tasks.
 */
export function CutStrip({ s, onDone }: { s: SessionSummary; onDone?: () => void }): VNode {
  const tr = t.value;
  const why =
    s.cutBy === 'bypass-off'
      ? 'card.cutBypassOff'
      : s.cutBy === 'prepared'
        ? 'card.cutPrepared'
        : s.cutBy === 'closed'
          ? 'card.cutClosed'
          : 'card.cut';
  return (
    <BannerBar
      tone="amber"
      class="bt-cut-strip"
      action={
        <div class="bt-turn-actions">
          <Button variant="primary" size="sm" onClick={() => void api.interrupted(s.id, true).then(() => onDone?.())}>
            {tr('card.resend')}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => void api.interrupted(s.id, false).then(() => onDone?.())}>
            {tr('card.dismiss')}
          </Button>
        </div>
      }
    >
      <div>{tr(why)}</div>
      {s.interrupted ? <code class="ds-mono bt-cut-message">{s.interrupted}</code> : null}
      {s.cutTasks.map((d, i) => (
        <div key={`t${i}`} class="ds-meta" title={shortTitle(d) !== d.trim() ? d.slice(0, 300) : undefined}>
          {tr('card.cutTask', { description: shortTitle(d) })}
        </div>
      ))}
      {s.cutCrons.map((c, i) => (
        <div key={`c${i}`} class="ds-meta">
          {tr('card.cutCron', { prompt: c.prompt, schedule: c.schedule })}
        </div>
      ))}
    </BannerBar>
  );
}
