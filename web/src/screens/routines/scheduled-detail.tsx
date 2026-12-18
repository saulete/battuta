import { useState } from 'preact/hooks';
import { t, openSession } from '../../store.ts';
import { api } from '../../api.ts';
import { dayTime, MAX_ATTEMPTS, cancelScheduled, sendScheduledNow, scheduledRefused, sendErrorText } from '../../routines.ts';
import { AutomateCanvas } from '../automate-canvas.tsx';
import { ActionMenu, Button, Field, Input, TextArea, TypeLabel } from '../../design/primitives.tsx';
import type { ScheduledView } from '../../../../src/shared/api.ts';
import { Facts, lang } from './parts.tsx';

const toLocalInput = (at: number) => { const d = new Date(at - new Date(at).getTimezoneOffset() * 60_000); return d.toISOString().slice(0, 16); };

export function ScheduledDetail({ s, sessionName, project }: { s: ScheduledView; sessionName: string; project?: string }) {
  const tr = t.value;
  const l = lang();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(s.text);
  const [at, setAt] = useState(toLocalInput(s.at));
  const save = async () => { const ms = new Date(at).getTime(); if (!text.trim() || !Number.isFinite(ms)) return; try { await api.editScheduled(s.id, { text: text.trim(), at: ms }); setEditing(false); } catch (e) { scheduledRefused(e); } };
  return (
    <AutomateCanvas
      item={{
        kind: 'routine',
        title: `«${s.text.slice(0, 80)}»`,
        meta: <><TypeLabel>{tr('routines.cls.scheduled')}</TypeLabel>{project && <span>{project}</span>}</>,
        readOnly: false,
        tabs: ['vista'],
      }}
      tab="vista"
      onTab={() => {}}
      actions={editing ? undefined : <>
        <Button variant="primary" size="sm" icon="send" disabled={s.sending} onClick={() => void sendScheduledNow(s.id)}>{tr('routines.sendNow')}</Button>
        <ActionMenu label={tr('automate.moreActions')} items={[
          { label: tr('routines.edit'), icon: 'pencil', disabled: s.sending, onClick: () => setEditing(true) },
          { label: tr('routines.cancel'), icon: 'close', danger: true, sep: true, disabled: s.sending, onClick: () => void cancelScheduled(s.id) },
        ]} />
      </>}
    >
      <div class="ac-form">
        <Facts rows={[
          ['routines.when', tr('routines.onceAt', { when: dayTime(l, s.at) })],
          ['routines.what', tr('routines.scheduledWhat', { text: s.text, name: sessionName })],
          ['routines.to', <Button variant="link" type="button" onClick={() => openSession(s.sessionId, { from: { kind: 'routines', key: `s-${s.id}` } })}>{sessionName}</Button>],
          ['routines.ifFails', tr('routines.scheduledIfFails')],
        ]} />
        {s.sending && <p class="meta">{tr('routines.sendingNow')}</p>}
        {s.lastError && <p class="error">{tr(s.attempts >= MAX_ATTEMPTS ? 'routines.sendGaveUp' : 'routines.sendRetrying', { detail: sendErrorText(s.lastError) })}</p>}
        {editing && (
          <div class="form">
            <Field label={tr('routines.what')}><TextArea rows={3} value={text} onInput={(e) => setText((e.target as HTMLTextAreaElement).value)} /></Field>
            <Field label={tr('routines.when')}><Input type="datetime-local" value={at} onInput={(e) => setAt((e.target as HTMLInputElement).value)} /></Field>
            <div class="actions"><Button variant="primary" size="sm" onClick={() => void save()}>{tr('routines.save')}</Button><Button variant="ghost" size="sm" onClick={() => setEditing(false)}>{tr('routines.cancel')}</Button></div>
          </div>
        )}
      </div>
    </AutomateCanvas>
  );
}
