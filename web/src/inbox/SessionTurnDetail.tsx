import { useEffect } from 'preact/hooks';
import type { VNode } from 'preact';
import { attention } from '../attention.ts';
import { AskActions, AskInput, askPhrase } from '../components/AskCard.tsx';
import { FileIcon } from '../components/FileIcon.tsx';
import { CutStrip } from '../components/SessionLifeStrips.tsx';
import { Button, Sheet, StatusBadge } from '../design/primitives.tsx';
import { pendingDeliverables } from '../deliverables-turn.ts';
import { rowName } from '../deliverables.ts';
import { ago, plainLine } from '../format.ts';
import { openDeliverable } from '../open-deliverable.ts';
import { externalLive, insideProject, projectName, projects, sessions } from '../sessions.ts';
import { sessionDone, sessionLater, sessionLaterDone } from '../session-turn-actions.ts';
import { appState, inboxOrigin, now, openSession, t } from '../store.ts';
import { reviewFolder } from '../folder-trust.ts';
import { openedFromTurn, setAsideOnLeave } from '../turn-blocks.ts';
import { stoppedKindKey } from './turn-rows.ts';
import { officeKey } from '../modules.ts';

/** What opens in a sheet: one session of Battuta, or one of outside Battuta. */
export type SessionTurnItem =
  | { kind: 'session'; sessionId: string; askId?: string }
  | { kind: 'outside'; outsideId: string };

export interface SessionTurnDetailProps {
  item: SessionTurnItem;
  onDone: () => void;
}

/**
 * The sheet of a session row of Te toca (spec 6): its waiting request, what its last turn said,
 * what it left, and «Ver en el chat» to Sesiones. It is the same on a computer and a phone, and
 * never fetches the chat: the session view the page already has answers everything here.
 */
export function SessionTurnDetail({ item, onDone }: SessionTurnDetailProps): VNode {
  return item.kind === 'outside' ? (
    <OutsideTurnDetail outsideId={item.outsideId} onDone={onDone} />
  ) : (
    <SessionSheet sessionId={item.sessionId} askId={item.askId} onDone={onDone} />
  );
}

function SessionSheet({ sessionId, askId, onDone }: { sessionId: string; askId?: string; onDone: () => void }): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const s = sessions.value.find((x) => x.id === sessionId);

  useEffect(() => {
    if (!s) onDone();
  }, [!!s]);

  if (!s) return <></>;
  const ask = askId ? s.asks.find((a) => a.id === askId) : undefined;
  const expired = attention(sessions.value, now.value).expired.has(s.id);
  const canLater = !ask && setAsideOnLeave(s, expired);
  const kind = ask
    ? tr(`ask.kind.${ask.ask}`)
    : s.interrupted !== null
      ? tr('card.kind.cut')
      : tr(stoppedKindKey(s, expired));
  const tone = ask || s.interrupted !== null ? 'amber' : s.lastTurnOk === false ? 'red' : s.unansweredSince !== null ? 'neutral' : 'green';
  const docs = pendingDeliverables.value.filter((d) => d.sessionId === s.id);
  const showDecision = !ask && s.interrupted === null && s.unansweredSince === null && s.unseen;
  const openChat = () => {
    openedFromTurn(s.id);
    openSession(s.id, { from: inboxOrigin() });
  };
  const later = async () => { if (await sessionLater(s)) onDone(); };
  const done = async () => { if (await sessionDone(s)) onDone(); };
  const doneLater = async () => { if (await sessionLaterDone(s)) onDone(); };

  return (
    <div class="bt-turn-detail bt-session-turn">
      <div class="bt-turn-detail-inner">
        <Sheet
          title={s.name}
          subtitle={`${projectName(s.projectPath)} · ${kind} · ${ago(lang, s.lastTurnAt ?? s.updatedAt, now.value)}${s.withoutSettings ? ` · ${tr('folderTrust.routineMark')}` : ''}`}
          actions={<>{<StatusBadge tone={tone}>{kind}</StatusBadge>}{s.withoutSettings && <Button variant="ghost" size="sm" onClick={() => void reviewFolder(s.cwd)}>{tr('folderTrust.routineMarkReview')}</Button>}</>}
        >
          {ask ? <AskActions sessionId={s.id} cwd={s.cwd} ask={ask} place="sheet" onDone={() => onDone()} /> : null}
          {s.interrupted !== null ? <CutStrip s={s} onDone={onDone} /> : null}
          {s.lastText ? (
            <section>
              <h3 class="ds-meta">{tr('inbox.summary')}</h3>
              <p class="ds-ui bt-session-turn-summary">{plainLine(s.lastText)}</p>
            </section>
          ) : null}
          {docs.length > 0 ? (
            <section>
              <h3 class="ds-meta">{tr('yourTurn.shownFiles')}</h3>
              <ul class="bt-turn-files" aria-label={tr('yourTurn.shownFiles')}>
                {docs.map((row) => {
                  const name = rowName(row);
                  return (
                    <li key={row.id} class="bt-turn-file-row">
                      <FileIcon name={row.path} image={row.kind === 'image'} />
                      <button
                        type="button"
                        class="bt-turn-file-name"
                        title={row.rel}
                        disabled={!row.open}
                        onClick={() => openDeliverable(row, { origin: inboxOrigin() })}
                      >
                        {name}
                      </button>
                      {row.caption ? <span class="ds-meta">{row.caption}</span> : null}
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}
          <div class="bt-turn-actions">
            {showDecision && canLater ? (
              <Button variant="secondary" size="sm" onClick={() => void later()}>
                {tr('card.later')}
              </Button>
            ) : null}
            {showDecision || s.unansweredSince !== null ? (
              <Button variant="ghost" size="sm" onClick={() => void (s.unansweredSince !== null ? doneLater() : done())}>
                {tr('card.done')}
              </Button>
            ) : null}
            <Button variant={ask ? 'secondary' : 'primary'} size="sm" onClick={openChat}>
              {tr('inbox.seeChat')}
            </Button>
          </div>
        </Sheet>
      </div>
    </div>
  );
}

function OutsideTurnDetail({ outsideId, onDone }: { outsideId: string; onDone: () => void }): VNode {
  const tr = t.value;
  const ext = externalLive.value.find((x) => x.id === outsideId);

  useEffect(() => {
    if (!ext) onDone();
  }, [!!ext]);

  if (!ext) return <></>;
  const project = projects.value.find((p) => insideProject(p.path, ext.cwd));
  const pending = ext.pending;
  const openChat = () => openSession(ext.id, { outside: true, from: inboxOrigin() });

  return (
    <div class="bt-turn-detail bt-session-turn">
      <div class="bt-turn-detail-inner">
        <Sheet
          title={ext.name ?? ext.id.slice(0, 8)}
          subtitle={`${project ? projectName(project.path) : projectName(ext.cwd)} · ${tr(officeKey('card.kind.ide', 'card.kind.ideOffice'))}`}
          actions={<StatusBadge tone="neutral">{tr(officeKey('card.kind.ide', 'card.kind.ideOffice'))}</StatusBadge>}
        >
          <p class="ds-ui">{tr(officeKey('outside.askedInIde', 'outside.askedInIdeOffice'))}</p>
          {pending ? (
            <>
              <p class="ds-ui">{askPhrase({ ask: 'permission', toolName: pending.name, input: pending.input, toolCall: pending.toolCall }, ext.cwd)}</p>
              <AskInput ask={{ toolName: pending.name, input: pending.input, toolCall: pending.toolCall }} cwd={ext.cwd} light />
            </>
          ) : null}
          <div class="bt-turn-actions">
            <Button variant="primary" size="sm" onClick={openChat}>
              {tr('inbox.seeChat')}
            </Button>
          </div>
        </Sheet>
      </div>
    </div>
  );
}
