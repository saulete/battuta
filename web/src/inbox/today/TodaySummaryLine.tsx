import type { VNode } from 'preact';
import { Button } from '../../design/primitives.tsx';
import { openFirstStepsGuide, shownFirstSteps, useFirstSteps } from '../../first-steps/index.ts';
import { turnOf, workingNow } from '../../sessions.ts';
import { appState, go, t } from '../../store.ts';
import { openImportantMail, todayMail, useTodayMail } from './today-data.ts';

interface Part {
  key: 'waiting' | 'see' | 'mail' | 'working' | 'steps';
  label: string;
  onClick: () => void;
}

/** A block of the list, from the phone's line: gives it the focus where it is (there is no second pane). */
function focusGroup(name: 'waiting' | 'see'): void {
  const group = document.querySelector<HTMLElement>(`.bt-inbox-pane [data-turn-group="${name}"]`);
  if (!group) return;
  group.scrollIntoView({ block: 'start' });
  if (!group.hasAttribute('tabindex')) group.setAttribute('tabindex', '-1');
  group.focus({ preventScroll: true });
}

/**
 * The line above the list on a phone: the same numbers as «Hoy», each part taking the person to its
 * place. A long list on a phone hides the cover (InboxWorkspace), and this line says it instead.
 * `withSteps` is the phone's own part: the cover already has the steps block.
 */
export function todaySummaryParts(scope: string | null = null, withSteps = false): Part[] {
  const tr = t.value;
  const turn = turnOf(scope);
  const working = workingNow(scope).count;
  const mail = todayMail.value;
  const office = appState.value?.modules?.profile === 'office';
  const parts: Part[] = [];
  if (turn.count.waiting > 0) {
    parts.push({
      key: 'waiting',
      label: turn.count.waiting === 1 ? tr('inbox.today.summaryWaitingOne') : tr('inbox.today.summaryWaitingN', { n: turn.count.waiting }),
      onClick: () => focusGroup('waiting'),
    });
  }
  if (turn.count.see > 0) {
    parts.push({
      key: 'see',
      label: turn.count.see === 1 ? tr('inbox.today.summarySeeOne') : tr('inbox.today.summarySeeN', { n: turn.count.see }),
      onClick: () => focusGroup('see'),
    });
  }
  if (mail && mail.accounts > 0 && mail.unread > 0) {
    parts.push({
      key: 'mail',
      label: mail.unread === 1 ? tr('inbox.today.summaryMailOne') : tr('inbox.today.summaryMailN', { n: mail.unread }),
      onClick: openImportantMail,
    });
  }
  if (working > 0) {
    const key = working === 1
      ? (office ? 'inbox.today.summaryWorkingOneOffice' : 'inbox.today.summaryWorkingOne')
      : (office ? 'inbox.today.summaryWorkingNOffice' : 'inbox.today.summaryWorkingN');
    parts.push({
      key: 'working',
      label: working === 1 ? tr(key) : tr(key, { n: working }),
      onClick: () => go('sessions'),
    });
  }
  const steps = withSteps ? shownFirstSteps() : null;
  if (steps) {
    parts.push({
      key: 'steps',
      label: tr('inbox.today.summaryFirstSteps', { done: steps.done, total: steps.steps.length }),
      onClick: openFirstStepsGuide,
    });
  }
  return parts;
}

export function TodaySummaryLine({ scope = null }: { scope?: string | null }): VNode | null {
  useTodayMail();
  useFirstSteps();
  const tr = t.value;
  const parts = todaySummaryParts(scope, true);
  if (!parts.length) return null;
  return (
    <nav class="bt-today-line" aria-label={tr('inbox.today.summaryLabel')}>
      {parts.map((part, i) => (
        <span key={part.key} class="bt-today-line-item">
          <Button variant="link" size="sm" onClick={part.onClick}>{part.label}</Button>
          {i < parts.length - 1 ? <span class="bt-today-line-sep" aria-hidden="true">·</span> : null}
        </span>
      ))}
    </nav>
  );
}
