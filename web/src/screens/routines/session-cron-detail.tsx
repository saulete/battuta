import { t, openSession } from '../../store.ts';
import { projectName } from '../../sessions.ts';
import { cronText, dayTime, entryTitle, type Entry } from '../../routines.ts';
import { AutomateCanvas } from '../automate-canvas.tsx';
import { ActionMenu, Button, TypeLabel } from '../../design/primitives.tsx';
import { Facts, lang } from './parts.tsx';

export function SessionCronDetail({ e }: { e: Extract<Entry, { cls: 'session' }> }) {
  const tr = t.value;
  const l = lang();
  return (
    <AutomateCanvas
      item={{
        kind: 'routine',
        title: entryTitle(e),
        meta: <><TypeLabel>{tr('routines.cls.session')}</TypeLabel><span>{projectName(e.session.projectPath)}</span></>,
        readOnly: true,
        tabs: ['vista'],
      }}
      tab="vista"
      onTab={() => {}}
      actions={<>
        <Button variant="primary" size="sm" onClick={() => openSession(e.session.id, { from: { kind: 'routines', key: e.key } })}>{tr('routines.seeIn', { name: e.session.name })}</Button>
        <ActionMenu label={tr('automate.moreActions')} items={[{ label: tr('routines.askSession'), icon: 'chat', onClick: () => openSession(e.session.id, { from: { kind: 'routines', key: e.key } }) }]} />
      </>}
    >
      <div class="ac-form">
        <Facts rows={[
          ['routines.when', e.next !== null ? tr('routines.nextAt', { when: cronText(e.cron.schedule, tr), next: dayTime(l, e.next) }) : cronText(e.cron.schedule, tr)],
          ['routines.what', tr('routines.cronWhat', { prompt: e.cron.prompt, name: e.session.name })],
          ['routines.perms', tr('routines.cronPerms', { name: e.session.name })],
          ['routines.ifFails', tr('routines.cronIfFails', { name: e.session.name })],
          ['routines.notify', tr('routines.cronNotify', { name: e.session.name })],
        ]} />
        <span class="meta">{tr('routines.sessionDies')}</span>
      </div>
    </AutomateCanvas>
  );
}
