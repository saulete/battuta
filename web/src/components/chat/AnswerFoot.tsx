import { useId, useState } from 'preact/hooks';
import { t, appState } from '../../store.ts';
import { isOn } from '../../modules.ts';
import { shownModelText } from '../../model-names.ts';
import { CLAUDE, refOf } from '../../../../src/shared/models.ts';
import { money, seconds, answerFigures } from '../../format.ts';
import type { ChatItem } from '../../../../src/shared/chat.ts';
import { Button } from '../../design/primitives.tsx';
import { copy } from './chat-shared.ts';

/**
 * The foot of a finished answer: its model and figures, its turn's cost and time, and «Copiar».
 * Without the development tools (Office) those figures are technical detail: folded behind
 * «Detalles», while «Copiar» stays at hand.
 */
export function AnswerFoot({ item, model, provider, turn }: { item: Extract<ChatItem, { kind: 'assistant' }>; model: string | null; provider?: string; turn?: Extract<ChatItem, { kind: 'turn' }> }) {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  // The model the message itself says: a project's own model, or the IDE's turns, show as they ran.
  // «<synthetic>»: a message Claude Code wrote itself, not a model's.
  const said = item.model && item.model !== '<synthetic>' ? (provider && provider !== CLAUDE ? shownModelText(refOf(provider, item.model)) : shownModelText(null, item.model)) : model;
  // Its own figures; the last answer of a turn also says the turn's, apart, as the turn's.
  const own = answerFigures(lang, item.usage, tr);
  const foot = [said ?? tr('session.claude'), ...(own ? [own] : [])];
  const plain = !isOn('vcs');
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const figures = <><span class="meta tiny">{foot.join(' · ')}</span>{turn && turn.ok && <span class="meta tiny foot-turn">{tr('session.turnCost', { cost: turnCost(lang, turn), seconds: seconds(lang, turn.durationMs) })}</span>}</>;
  const copyButton = <Button variant="link" type="button" onClick={() => void copy(item.text)}>{tr('session.copy')}</Button>;
  if (!plain) return <div class="msg-foot">{figures}{copyButton}</div>;
  return (
    <div class="msg-foot">
      <Button variant="link" type="button" ariaExpanded={open} ariaControls={open ? detailsId : undefined} onClick={() => setOpen(!open)}>{tr('session.footDetails')}</Button>
      {open && <span id={detailsId} class="foot-details">{figures}</span>}
      {copyButton}
    </div>
  );
}

/**
 * What a turn cost, said as it is known (spec 6): money from the provider or Claude Code's prices;
 * «cuota fija, sin cargo por turno» and the tokens for a flat rate; only the tokens when there is no price.
 */
export function turnCost(lang: import('../../../../src/shared/i18n/t.ts').Lang, turn: { costUsd: number | null; costSource?: string; tokens?: number | null }): string {
  const tr = t.value;
  const tokens = turn.tokens != null ? tr('cost.tokens', { n: turn.tokens.toLocaleString(lang) }) : '';
  if (turn.costSource === 'plan') return [tr('cost.plan'), tokens].filter(Boolean).join(' · ');
  if (turn.costSource === 'none' || (turn.costUsd === null && turn.costSource)) return tokens || '—';
  return money(lang, turn.costUsd);
}
