import { useEffect, useState } from 'preact/hooks';
import { request, post } from '../api.ts';
import { t } from '../store.ts';
import { showToast } from '../toast.ts';
import { Field, Switch } from '../design/primitives.tsx';

/**
 * The session's switch «read and search without asking inside this folder», and the note that
 * OpenCode has no «Decide sola». It lives in a component of its own: the session screen is frozen.
 * The switch is of that session and that person, and the server checks every read again (a link
 * out, a secret-looking name or a forbidden place still asks).
 */
export function SessionReads({ sessionId }: { sessionId: string }) {
  const tr = t.value;
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void request(`/api/sessions/${encodeURIComponent(sessionId)}/reads`).then((r) => r.json() as Promise<{ on?: boolean }>).then(
      (v) => { if (live) setOn(v.on === true); },
      () => { if (live) setOn(false); },
    );
    return () => { live = false; };
  }, [sessionId]);
  const turn = async (next: boolean) => {
    const before = on;
    setOn(next);
    try {
      await post(`/api/sessions/${encodeURIComponent(sessionId)}/reads`, { on: next });
    } catch {
      setOn(before);
      showToast(tr('files.failed', { detail: '' }));
    }
  };
  return (
    <Field inline label={tr('session.readsInside')} hint={tr('session.readsInsideHelp')}>
      <Switch checked={on === true} disabled={on === null} onChange={(next) => void turn(next)} />
    </Field>
  );
}
