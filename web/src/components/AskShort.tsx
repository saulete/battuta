import type { VNode } from 'preact';
import { useRef, useState } from 'preact/hooks';
import type { AskView } from '../../../src/shared/api.ts';
import type { AskAnswer } from '../api.ts';
import { askReading } from '../ask-shown.ts';
import { Button } from '../design/primitives.tsx';
import { t } from '../store.ts';
import { answerAsk, AskInput, AskSaid, AskWarnings, askPhrase, namedFile, OutsideNote, RuleButton } from './AskCard.tsx';
import { SourcesApproval } from './AskSources.tsx';

/**
 * A permission answered from a short place (a tile of the control room, the bell): the same as its
 * card, in small — what it wants, what the assistant says, the real order whole (a long one scrolls
 * inside its box) and its answers. Only a command the assistant has not said is not allowed from here:
 * there is nothing to read, and the session is opened.
 * `always`: offers «Permitir siempre» too, with its rule in sight.
 */
export function AskShort({ sessionId, cwd, ask, open, always, onDone }: {
  sessionId: string; cwd: string; ask: AskView; open: { label: string; go: () => void }; always?: boolean; onDone?: () => void;
}): VNode {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  // Read at once: a second click comes before the button is drawn off.
  const answering = useRef(false);
  const reading = askReading(ask);
  const named = namedFile(ask);
  const answer = (decision: Extract<AskAnswer, { kind: 'permission' }>['decision']) => {
    if (answering.current) return;
    answering.current = true;
    setBusy(true);
    void answerAsk(sessionId, ask, { kind: 'permission', decision }, onDone).finally(() => { answering.current = false; setBusy(false); });
  };
  const what = <p class="ask-short-what"><strong>{tr('ask.kind.permission')}:</strong> {askPhrase(ask, cwd, { own: true })}</p>;
  const see = <Button variant={reading.noOrder ? 'primary' : 'ghost'} size="sm" onClick={open.go}>{open.label}</Button>;
  if (ask.sources) {
    return (
      <div class="ask-short">
        {what}
        <SourcesApproval groups={ask.sources} answer={(yes) => answerAsk(sessionId, ask, { kind: 'permission', decision: yes ? 'allow' : 'deny' }, onDone)} />
        <div class="actions">{see}</div>
      </div>
    );
  }
  return (
    <div class="ask-short">
      {what}
      <AskSaid ask={ask} short />
      <AskInput ask={ask} cwd={cwd} light named={named} />
      <AskWarnings reading={reading} />
      <OutsideNote outside={ask.outside} named={named} />
      <div class="actions">
        <Button variant="danger" size="sm" disabled={busy} onClick={() => answer('deny')}>{tr('ask.deny')}</Button>
        {reading.noOrder ? null : <Button variant="primary" size="sm" disabled={busy} onClick={() => answer('allow')}>{tr('ask.allowOnce')}</Button>}
        {see}
        {always && ask.rule && !reading.noOrder ? (
          <RuleButton link rule={ask.rule} tip={tr('ask.alwaysRule', { rule: ask.rule })} onClick={() => answer('always')}>{tr('sessions.room.allowAlways')}</RuleButton>
        ) : null}
      </div>
    </div>
  );
}
