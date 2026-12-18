import type { ChatItem } from '../../../../src/shared/chat.ts';
import { withoutBlocks } from '../../../../src/shared/builder-text.ts';
import { hidesData } from './chat-shared.ts';
import { Formatted } from './Formatted.tsx';
import { AnswerFoot } from './AnswerFoot.tsx';

export function Assistant({ item, model, provider, turn, cwd, sessionId }: { item: Extract<ChatItem, { kind: 'assistant' }>; model: string | null; provider?: string; turn?: Extract<ChatItem, { kind: 'turn' }>; cwd: string; sessionId: string }) {
  return (
    <div class={`msg assistant${item.streaming ? ' streaming' : ''}`}>
      {/* While it streams, plain text; finished, formatted. */}
      <Formatted text={hidesData(sessionId) ? withoutBlocks(item.text) : item.text} plain={item.streaming} cwd={cwd} sessionId={sessionId} msg={item.id.split('#')[0]} class="text ds-prose" />
      {!item.streaming && <AnswerFoot item={item} model={model} provider={provider} turn={turn} />}
    </div>
  );
}
