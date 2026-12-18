import { t, openSession } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { sessions } from '../sessions.ts';
import { assistantName } from '../assistants.ts';
import type { SessionSummary } from '../../../src/shared/api.ts';
import { savedAssistant } from '../../../src/shared/assistants.ts';

/**
 * A start waiting for a place: which cap, why there is one, and a link to each of the person's
 * sessions of that assistant that hold one (working or waiting for them: the idle ones were already put
 * to sleep to make room). Places taken that this page does not list (another of the person's Battutas,
 * an assistant left running after a restart, other people's on the server) are said, never invented.
 */
export function PlaceWaitBanner({ s }: { s: SessionSummary }) {
  const tr = t.value;
  const w = s.placeWait;
  if (!w) return null;
  const assistant = assistantName(s);
  const holders = sessions.value.filter((x) => x.id !== s.id && savedAssistant(x.assistant) === savedAssistant(s.assistant) && x.status === 'open'
    && (x.state === 'idle' || x.state === 'running' || x.state === 'requires_action' || (x.state === 'starting' && !x.placeWait)));
  const vars = { running: String(w.running), limit: String(w.limit), assistant };
  return (
    <div class="session-banner attn" role="status">
      <span>{tr(w.cap === 'person' ? 'session.placeWaitPerson' : 'session.placeWaitTotal', vars)}</span>
      {holders.length > 0 && (
        <span>
          {' '}{tr('session.placeWaitHolders')}{' '}
          {holders.map((x, i) => (
            <span key={x.id}>
              {i > 0 && ', '}
              <Button variant="link" type="button" onClick={() => openSession(x.id)}>{x.name}</Button>
            </span>
          ))}
          {w.cap === 'person' && holders.length < w.running ? <>{' '}{tr('session.placeWaitOthers')}</> : '.'}
        </span>
      )}
      {holders.length === 0 && <span>{' '}{w.cap === 'total' ? tr('session.placeWaitNoneHere') : tr('session.placeWaitNotSeen')}</span>}
    </div>
  );
}
