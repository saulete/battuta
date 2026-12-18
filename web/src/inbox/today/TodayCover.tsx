import type { VNode } from 'preact';
import { askPhrase, namedFile, OutsideNote } from '../../components/AskCard.tsx';
import { Button, Sheet } from '../../design/primitives.tsx';
import { isMac } from '../../shell/shell-helpers.ts';
import { appState, go, now, t } from '../../store.ts';
import { buildTurnRows, type TurnEntry } from '../turn-rows.ts';
import { DeliveredBlock, MailBlock, NextBlock, WorkingBlock } from './TodayBlocks.tsx';
import { TodaySteps } from './TodaySteps.tsx';
import { todayFirstSteps, useTodayFirstSteps } from './today-steps.ts';
import { firstActaOf, nextTodayTomorrow, todayDelivered, todayMail, useTodayData, workingNow } from './today-data.ts';
import { todaySummaryParts } from './TodaySummaryLine.tsx';
import './today.css';

export interface TodayCoverProps {
  /** The row's own action: «Abrir» here does exactly what pressing its row in the list does. */
  onActivate: (entry: TurnEntry) => void;
  /** The standard Asistente, with the same box as ⌘J. */
  onOpenGuide: () => void;
}

/** The one thing that waits, with the question it asks when it has one. */
function FirstWaiting({ entry, onActivate }: { entry: TurnEntry; onActivate: (entry: TurnEntry) => void }): VNode {
  const tr = t.value;
  // Never a path of the system: relative to its folder, or the file's name marked as outside (the card says it whole).
  const phrase = entry.askCard ? askPhrase(entry.askCard.ask, entry.askCard.session.cwd, { fileName: true }) : null;
  return (
    <div class="bt-today-first">
      <span class="bt-today-dot bt-today-dot--amber" aria-hidden="true" />
      <div class="bt-today-first-text">
        <p class="bt-today-first-title"><strong>{entry.title}</strong></p>
        <p class="bt-today-first-line">
          {phrase ? `«${phrase}»` : entry.subtitle}
          {entry.meta ? ` · ${entry.meta}` : ''}
        </p>
        {/* Outside the session's folder, the same note as the permission card. */}
        {entry.askCard ? <OutsideNote outside={entry.askCard.ask.outside} named={namedFile(entry.askCard.ask)} fileName /> : null}
      </div>
      <Button
        variant="primary"
        size="sm"
        ariaLabel={tr('inbox.today.openNamed', { name: entry.title })}
        onClick={() => onActivate(entry)}
      >
        {tr('inbox.today.open')}
      </Button>
    </div>
  );
}

/** The box for asking the Asistente for something, which opens the same one as ⌘J. */
function AskBox({ onOpen, office }: { onOpen: () => void; office: boolean }): VNode {
  const tr = t.value;
  const mac = isMac();
  return (
    <Button
      variant="secondary"
      ai
      class="bt-today-ask"
      aria-keyshortcuts={mac ? 'Meta+J' : 'Control+J'}
      onClick={onOpen}
    >
      <span class="bt-today-ask-text">{tr(office ? 'inbox.today.askPlaceholderOffice' : 'inbox.today.askPlaceholder')}</span>
      <span class="bt-today-ask-key" aria-hidden="true">{mac ? '⌘J' : 'Ctrl+J'}</span>
    </Button>
  );
}

/**
 * «Hoy», the second pane of the Bandeja with nothing open: the date, the one thing that waits, the
 * blocks of what the list does not already say, and the box for the Asistente. A block with nothing
 * in it, or of a module that is off, is not drawn; «Todo al día» is said without alarm.
 */
export function TodayCover({ onActivate, onOpenGuide }: TodayCoverProps): VNode {
  useTodayData();
  useTodayFirstSteps();
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const office = appState.value?.modules?.profile === 'office';
  const rows = buildTurnRows(null);
  const working = workingNow();
  const next = nextTodayTomorrow();
  const delivered = todayDelivered.value;
  const mail = todayMail.value;
  const steps = todayFirstSteps();
  const first = firstActaOf(rows, delivered, mail, working.count, next);
  const calm = rows.waitingEntries.length === 0 && rows.seeEntriesList.length === 0 && working.count === 0;
  const allDone = !first && calm && rows.laterEntriesList.length === 0;
  const firstWaiting = rows.waitingEntries[0];
  const parts = todaySummaryParts();
  const summary = [
    ...(calm ? [tr('inbox.today.summaryNothing')] : []),
    ...parts.map((part) => part.label),
  ].join(' · ');
  const weekday = new Intl.DateTimeFormat(lang, { weekday: 'long' }).format(now.value);
  const rest = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'long' }).format(now.value);
  const date = tr('inbox.today.date', { weekday, rest });
  const mailBlock = mail && mail.accounts > 0 && mail.rows.length > 0 ? <MailBlock mail={mail} /> : null;
  return (
    <div class="bt-turn-detail bt-today">
      <div class="bt-turn-detail-inner">
        <Sheet padded={false} class="bt-today-sheet">
          <div class="bt-today-body">
            {first ? (
              <>
                <h2 class="bt-today-calm">{tr('inbox.today.firstActaTitle')}</h2>
                <p class="bt-today-summary">{tr(office ? 'inbox.today.firstActaLineOffice' : 'inbox.today.firstActaLine')}</p>
                <p class="bt-today-acta">
                  <Button
                    variant="link"
                    iconRight="chevron-right"
                    onClick={() => go('deliverables', undefined, undefined, { doc: first.deliverable.id })}
                  >
                    {tr('inbox.today.firstActaOpen')}
                  </Button>
                </p>
                {steps ? (
                  <>
                    <p class="bt-today-steps-lead">{tr('inbox.today.firstSteps.now')}</p>
                    <TodaySteps steps={steps} />
                  </>
                ) : null}
              </>
            ) : (
              <>
                <h2 class="bt-today-date">{date}</h2>
                {allDone ? <p class="bt-today-calm">{tr('inbox.today.allDone')}</p> : null}
                {summary ? <p class="bt-today-summary">{summary}</p> : null}
                {firstWaiting ? <FirstWaiting entry={firstWaiting} onActivate={onActivate} /> : null}
                {mailBlock || working.count > 0 || next.length > 0 || delivered.length > 0 ? (
                  <div class="bt-today-blocks">
                    {mailBlock}
                    {working.count > 0 ? <WorkingBlock working={working} /> : null}
                    {next.length > 0 ? <NextBlock items={next} /> : null}
                    {delivered.length > 0 ? <DeliveredBlock rows={delivered} /> : null}
                  </div>
                ) : null}
                {steps ? <TodaySteps steps={steps} /> : null}
              </>
            )}
            <AskBox onOpen={onOpenGuide} office={!!office} />
          </div>
        </Sheet>
      </div>
    </div>
  );
}
