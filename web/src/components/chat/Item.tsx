import type { ComponentChildren } from 'preact';
import { reviewFolder } from '../../folder-trust.ts';
import { t, appState } from '../../store.ts';
import { seconds } from '../../format.ts';
import type { ChatItem } from '../../../../src/shared/chat.ts';
import type { AskView } from '../../../../src/shared/api.ts';
import { AskCard, WaitCard, WaitBody, askIcon, askPhrase, FoldedPermission } from '../AskCard.tsx';
import { ProposalCard } from '../ProposalCard.tsx';
import { FlowProposalCard } from './FlowProposalCard.tsx';
import { SkillProposalCard } from '../SkillProposalCard.tsx';
import { SessionProposalCard } from '../SessionProposalCard.tsx';
import { AskAgain } from '../AskAgain.tsx';
import { lostCards } from '../../pending-proposals.ts';
import { routinesView } from '../../routines.ts';
import { libraryView } from '../../library.ts';
import { sessionProposals } from '../../session-proposals.ts';
import { ShortText } from '../ShortText.tsx';
import { sessionById } from '../../sessions.ts';
import { Button, StatusBadge, badgeTone } from '../../design/primitives.tsx';
import type { TaskItem } from '../../command-tasks.ts';
import { StartupNotice } from '../StartupNotice.tsx';
import type { ProposalItem } from './chat-types.ts';
import { TASK_STATUS } from './chat-shared.ts';
import { ThinkingRow } from './ThinkingRow.tsx';
import { ToolItem } from './ToolItem.tsx';
import { Assistant } from './Answer.tsx';
import { turnCost } from './AnswerFoot.tsx';
import { UserMessage } from './UserMessage.tsx';

const OUTCOME_TONE: Record<string, string> = { allowed: 'ok', 'allowed-always': 'ok', 'accepted-edits': 'ok', answered: 'ok', built: 'ok', 'built-accepting': 'ok', denied: 'bad', unanswered: 'bad', revised: '', cancelled: '' };

/** A compact notice: who asked when known, whether it was automatic, and the context it had. */
function compactText(item: Extract<ChatItem, { kind: 'notice' }>, tr: typeof t.value, lang: string): string {
  const tokens = item.text ? Number(item.text).toLocaleString(lang) : null;
  const key = item.by === 'battuta'
    ? tokens ? 'session.compactBattutaTokens' : 'session.compactBattuta'
    : item.auto
      ? tokens ? 'session.compactAutoTokens' : 'session.compactAuto'
      : tokens ? 'session.compactTokens' : 'session.compact';
  return tr(key, tokens ? { tokens } : undefined);
}

export function Item({ item, all, cwd, projectPath, sessionId, asks, children, model, provider, turn, onAnswered, renderProposal, asksElsewhere = false, task }: { item: ChatItem; all?: readonly ChatItem[]; cwd: string; projectPath?: string; sessionId: string; asks: AskView[]; children?: ChatItem[]; model: string | null; provider?: string; turn?: Extract<ChatItem, { kind: 'turn' }>; onAnswered?: () => void; renderProposal?: (item: ProposalItem) => ComponentChildren; asksElsewhere?: boolean; task?: TaskItem }) {
  const isLost = (id: string) => (item.kind === 'session-proposal' || item.kind === 'skill-proposal') && item.restored === 'transcript' && lostCards(sessionId, all ?? []).some((p) => p.id === id);
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  switch (item.kind) {
    case 'user':
      return <UserMessage item={item} cwd={cwd} sessionId={sessionId} />;
    case 'assistant':
      return <Assistant item={item} model={model} provider={provider} turn={turn} cwd={cwd} sessionId={sessionId} />;
    case 'thinking':
      return <ThinkingRow item={item} sessionId={sessionId} />;
    case 'tool':
      return <ToolItem item={item} cwd={cwd} sessionId={sessionId} children={children} projectPath={projectPath} task={task} />;
    case 'task':
      // A task of a call is said on that call's row (rows() leaves it out). One with no call it surely
      // belongs to keeps its line. Running tasks are in the strip above; here, only how they ended.
      if (item.status === 'running') return null;
      // Its description in a short title: a script given as the description never fills the chat.
      return <div class="row-note"><StatusBadge tone={item.status === 'failed' ? 'red' : item.status === 'completed' ? 'green' : 'neutral'}>{tr(TASK_STATUS[item.status] ?? 'task.running')}</StatusBadge> <ShortText class="row-note-text" text={item.description} /></div>;
    case 'turn':
      // A good turn's cost goes in the foot of its answer; a failed or stopped one says so here.
      if (item.ok) return turn ? null : <div class="row-note">{tr('session.turnCost', { cost: turnCost(lang, item), seconds: seconds(lang, item.durationMs) })}</div>;
      // Stopped because a permission was denied: the notice above says so; no «error» row.
      if (item.subtype === 'denied') return null;
      // Taken over by the message after it (that turn runs next): no error, said plainly.
      if (item.end === 'superseded') return <div class="row-note">{tr('session.superseded')}</div>;
      if (item.end === 'stopped') return <div class="row-note bad">{tr('session.interrupted')}</div>;
      if (item.end === 'refused') return <div class="row-note bad">{tr('session.refused')}</div>;
      return <div class="row-note bad">{item.subtype === 'error_during_execution' ? tr('session.interrupted') : tr('session.turnFailed')}</div>;
    case 'ask': {
      const live = item.status === 'waiting' ? asks.find((a) => a.id === item.id) : undefined;
      if (live && asksElsewhere) return null;
      if (live) return <AskCard sessionId={sessionId} cwd={cwd} ask={live} onDone={onAnswered} />;
      // A permission already answered stays folded to one line; a question or a plan keeps its card.
      if (item.ask === 'permission') return <FoldedPermission item={item} cwd={cwd} />;
      const status = item.status === 'waiting' ? 'cancelled' : item.status;
      return (
        <WaitCard resolved class="in-chat" icon={askIcon(item.ask)} tone="attn" title={<strong class="wait-kind">{tr(`ask.kind.${item.ask}`)}</strong>} meta="" phrase={askPhrase(item, cwd)}>
          <WaitBody class="outcome">
            <StatusBadge tone={badgeTone(OUTCOME_TONE[status] ?? '')}>{tr(`ask.done.${status}`)}</StatusBadge>
            {item.note && <span class="meta">«{item.note}»</span>}
          </WaitBody>
        </WaitCard>
      );
    }
    // A card drawn again from the transcript starts over once Battuta's own proposal is read.
    // Lost in a restart: as the chat around it says (not proposed again later).
    case 'proposal':
      // A panel of the builder draws its own card (its changes, with «Deshacer»); the chat's is the usual one.
      // A routine with steps has its own card, built by the server (P8b): the usual one is for AI and scripts.
      return renderProposal ? <>{renderProposal(item)}</> : item.routine.kind === 'flow'
        ? <FlowProposalCard key={item.restored && routinesView.value.proposals.some((p) => p.id === item.id) ? 'kept' : 'chat'} item={item} sessionId={sessionId} />
        : <ProposalCard key={item.restored && routinesView.value.proposals.some((p) => p.id === item.id) ? 'kept' : 'chat'} item={item} sessionId={sessionId} />;
    case 'skill-proposal':
      return <SkillProposalCard key={item.restored && libraryView.value?.proposals.some((p) => p.id === item.id) ? 'kept' : 'chat'} item={item} sessionId={sessionId} lost={isLost(item.id)} askAgain={<AskAgain sessionId={sessionId} items={all ?? []} itemId={item.id} />} />;
    case 'session-proposal':
      return <SessionProposalCard key={item.restored && sessionProposals.value?.some((p) => p.id === item.id) ? 'kept' : 'chat'} item={item} sessionId={sessionId} lost={isLost(item.id)} askAgain={<AskAgain sessionId={sessionId} items={all ?? []} itemId={item.id} />} />;
    case 'notice':
      if (item.notice === 'folder-trust') {
        const cwd = sessionById(sessionId)?.cwd;
        return (
          <div class="tool-row notice" role="status">
            <span class="grow meta">{tr(item.vars?.reason === 'changed' ? 'folderTrust.noticeChanged' : item.vars?.reason === 'new-worktree' ? 'folderTrust.noticeNewWorktree' : 'folderTrust.noticeUntrusted')}</span>
            {cwd && item.vars?.reason !== 'new-worktree' && <Button variant="link" type="button" onClick={() => void reviewFolder(cwd)}>{tr('folderTrust.noticeReview')}</Button>}
          </div>
        );
      }
      if (item.notice === 'startup' && item.code) {
        return <StartupNotice view={appState.value?.startup ?? null} code={item.code} vars={item.vars} detail={item.detail} sessionId={sessionId} where="chat" />;
      }
      return (
        <div class={`tool-row notice${item.notice === 'error' || item.notice === 'limit' ? ' bad' : ''}`}>
          <span class="grow meta">
            {item.notice === 'compact' ? compactText(item, tr, lang)
              : item.notice === 'limit' ? tr('session.limit') : item.notice === 'limit-warning' ? tr('session.limitWarning') : item.text}
          </span>
        </div>
      );
  }
}
