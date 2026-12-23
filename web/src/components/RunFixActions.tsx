import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { RoutineView, RunView } from '../../../src/shared/api.ts';
import type { SessionOrigin } from '../origin.ts';
import { openSession, t } from '../store.ts';
import { sessions } from '../sessions.ts';
import { fixRunInSession } from '../run-fix.ts';
import { Button, Dialog, Field, TextArea } from '../design/primitives.tsx';
import { FlowAskDialog } from './FlowAskDialog.tsx';

/**
 * «Arreglarla» on a run: a session looks at it and proposes the change. It is a danger button when it
 * failed and, with nothing to fix, a discreet «Pedir un cambio», always in the same place; the dialog asks
 * what was expected (optional after a failure, required after a good run). A run with a fix keeps a
 * link to that session. A mark saved before this (issue 64) is not shown; it stays with the run.
 * A routine with steps opens its own session (`FlowAskDialog`): the flow, the run, its failed cases
 * and their step, never the session of an AI routine's change. `failed` says a run went wrong even
 * when its row ended well (a flow run with cases it could not review).
 */
export function RunFixActions({ run, routine, from, failed: failedNow }: { run: RunView; routine: RoutineView | undefined; from: SessionOrigin; failed?: boolean }): VNode | null {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const [expected, setExpected] = useState('');
  const [busy, setBusy] = useState(false);
  // The run the page just fixed: the link shows at once, before the routines come back.
  const [justFixed, setJustFixed] = useState<string | null>(null);
  if (!routine || (run.status !== 'ok' && run.status !== 'failed')) return null;
  const failed = failedNow ?? run.status === 'failed';
  const fixed = justFixed ?? run.fix?.sessionId;
  const fixedName = fixed ? sessions.value.find((s) => s.id === fixed)?.name || tr('routines.fix.unnamedSession') : '';
  const action = tr(failed ? 'routines.fix.action' : 'routines.fix.ask');
  const fieldId = `run-fix-expected-${run.id}`;
  const close = () => { if (!busy) setOpen(false); };
  const accept = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const sessionId = await fixRunInSession(run, routine, expected.trim());
      if (sessionId) { setJustFixed(sessionId); setOpen(false); }
    } finally {
      setBusy(false);
    }
  };
  return (
    <span class="run-fix">
      {fixed && (
        <Button variant="link" size="sm" type="button" class="run-fix-link" tip={fixedName} onClick={() => openSession(fixed, { from })}>
          <span class="run-fix-link-text">{tr('routines.fix.fixedIn', { name: fixedName })}</span>
        </Button>
      )}
      <Button variant={failed ? 'danger' : 'link'} size="sm" type="button" disabled={busy} onClick={() => { setExpected(''); setOpen(true); }}>
        {action}
      </Button>
      {open && routine.kind === 'flow' && (
        <FlowAskDialog routine={routine} purpose="fix" run={run.id} failed={failed} onClose={() => setOpen(false)} onOpened={setJustFixed} />
      )}
      {open && routine.kind !== 'flow' && (
        <Dialog
          title={tr(failed ? 'routines.fix.title' : 'routines.fix.askTitle', { name: routine.name })}
          onClose={close}
          initialFocus={() => document.getElementById(fieldId)}
          actions={<>
            <Button type="button" disabled={busy} onClick={close}>{tr('common.cancel')}</Button>
            <Button variant="primary" type="button" disabled={busy || (!failed && !expected.trim())} onClick={() => void accept()}>
              {action}
            </Button>
          </>}
        >
          <p>{tr('routines.fix.lead')}</p>
          <Field id={fieldId} label={tr('routines.fix.expected')} hint={tr(failed ? 'routines.fix.optional' : 'routines.fix.required')}>
            <TextArea id={fieldId} rows={3} placeholder={tr('routines.fix.placeholder')} value={expected} onInput={(e) => setExpected((e.target as HTMLTextAreaElement).value)} />
          </Field>
        </Dialog>
      )}
    </span>
  );
}
