import type { ComponentChildren, VNode } from 'preact';
import type { DeliverableRow } from '../../../../src/shared/api.ts';
import type { MailThreadRow } from '../../../../src/shared/mail.ts';
import { Button, ListRow } from '../../design/primitives.tsx';
import { rowName } from '../../deliverables.ts';
import { doingText } from '../../doing.ts';
import { elapsed } from '../../format.ts';
import { mailAccount, openMail, pickMailTab } from '../../mail.ts';
import { rowTime, type Entry } from '../../routines.ts';
import { entryTitle } from '../../routines.ts';
import { projectName, type WorkingNow } from '../../sessions.ts';
import { appState, go, inboxOrigin, now, openSession, t } from '../../store.ts';
import { openImportantMail, type TodayMail } from './today-data.ts';

const Dot = ({ tone }: { tone: 'amber' | 'accent' | 'green' }) => (
  <span class={`bt-today-dot bt-today-dot--${tone}`} aria-hidden="true" />
);

/** One block of «Hoy»: its heading, at most three rows, and its way on. */
function Block({ title, more, children }: { title: string; more: { label: string; onClick: () => void }; children: ComponentChildren }): VNode {
  return (
    <section class="bt-today-block">
      <h3 class="bt-today-label">{title}</h3>
      {children}
      <Button variant="link" size="sm" class="bt-today-more" iconRight="chevron-right" onClick={more.onClick}>
        {more.label}
      </Button>
    </section>
  );
}

/** The important mail still unread: who, the subject and the hour; never a body and never marked as read. */
export function MailBlock({ mail }: { mail: TodayMail }): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const openThread = (row: MailThreadRow) => {
    pickMailTab('important', 'link');
    mailAccount.value = row.account;
    openMail(row.id);
  };
  const more = mail.unread === 1 ? tr('inbox.today.moreMailOne') : tr('inbox.today.moreMail', { n: mail.unread });
  return (
    <Block title={tr('inbox.today.blockMail')} more={{ label: more, onClick: openImportantMail }}>
      {mail.rows.slice(0, 3).map((row) => (
        <ListRow
          key={row.id}
          title={row.fromName || row.from}
          subtitle={row.subject || tr('mail.noSubject')}
          meta={rowTime(lang, row.receivedAt, now.value)}
          onClick={() => openThread(row)}
        />
      ))}
    </Block>
  );
}

/** What works now, with what it is doing and how long it has been at it. */
export function WorkingBlock({ working }: { working: WorkingNow }): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const office = appState.value?.modules?.profile === 'office';
  const room = Math.max(0, 3 - working.sessions.length);
  return (
    <Block title={tr('inbox.today.blockWorking')} more={{ label: tr(office ? 'inbox.today.moreWorkingOffice' : 'inbox.today.moreWorking'), onClick: () => go('sessions') }}>
      {working.sessions.slice(0, 3).map((s) => (
        <ListRow
          key={s.id}
          leading={<Dot tone="accent" />}
          title={s.name}
          subtitle={s.state === 'orphan' ? tr('running.orphanMeta') : doingText(s)}
          meta={s.busySince ? elapsed(lang, Math.max(0, now.value - s.busySince)) : undefined}
          onClick={() => openSession(s.id, { from: inboxOrigin() })}
        />
      ))}
      {working.outside.slice(0, room).map((x) => (
        <ListRow
          key={x.id}
          leading={<Dot tone="accent" />}
          title={x.name ?? x.id.slice(0, 8)}
          subtitle={tr('running.outside')}
          onClick={() => openSession(x.id, { outside: true, from: inboxOrigin() })}
        />
      ))}
    </Block>
  );
}

/** Routines and scheduled messages of today and tomorrow, each one opening its row in Automatizar. */
export function NextBlock({ items }: { items: Entry[] }): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const kind = (entry: Entry): string => {
    if (entry.cls === 'scheduled') return tr('inbox.today.scheduled');
    if (entry.cls === 'cloud') return tr('inbox.today.cloudRoutine');
    if (entry.cls === 'session') return tr('routines.cls.session');
    return tr('inbox.today.routine');
  };
  return (
    <Block title={tr('inbox.today.blockNext')} more={{ label: tr('inbox.today.moreNext'), onClick: () => go('routines') }}>
      {items.map((entry) => (
        <ListRow
          key={entry.key}
          title={entryTitle(entry)}
          subtitle={kind(entry)}
          meta={entry.next === null ? undefined : rowTime(lang, entry.next, now.value)}
          onClick={() => go('routines', entry.key)}
        />
      ))}
    </Block>
  );
}

/** What was delivered since yesterday, each document opening in Entregables. */
export function DeliveredBlock({ rows }: { rows: DeliverableRow[] }): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const office = appState.value?.modules?.profile === 'office';
  return (
    <Block title={tr(office ? 'inbox.today.blockDeliveredOffice' : 'inbox.today.blockDelivered')} more={{ label: tr(office ? 'inbox.today.moreDeliveredOffice' : 'inbox.today.moreDelivered'), onClick: () => go('deliverables') }}>
      {rows.slice(0, 3).map((row) => (
        <ListRow
          key={row.id}
          leading={<Dot tone="green" />}
          title={rowName(row)}
          subtitle={row.sessionName ?? row.routineName ?? row.caption ?? projectName(row.projectPath)}
          meta={rowTime(lang, row.at, now.value)}
          onClick={() => go('deliverables', undefined, undefined, { doc: row.id })}
        />
      ))}
    </Block>
  );
}
