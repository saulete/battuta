import type { ChatItem } from '../../../../src/shared/chat.ts';

export type Tool = Extract<ChatItem, { kind: 'tool' }>;
export type Thinking = Extract<ChatItem, { kind: 'thinking' }>;
export type ProposalItem = Extract<ChatItem, { kind: 'proposal' }>;
