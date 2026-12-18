import { counts } from './sessions.ts';

/** The tab's title: «(N) Battuta» while N chats wait for you (Te toca), else «Battuta». */
export function pageTitle(): string {
  const n = counts.value.yourTurn;
  return n > 0 ? `(${n}) Battuta` : 'Battuta';
}
