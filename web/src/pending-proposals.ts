import { routinesView } from './routines.ts';
import { libraryView } from './library.ts';
import { sessionProposals } from './session-proposals.ts';
import { proposalName } from './session-proposal-actions.ts';
import { isOn } from './modules.ts';
import { skillProposalName } from '../../src/shared/proposal-names.ts';
import { makeT } from '../../src/shared/i18n/t.ts';
import type { ChatItem } from '../../src/shared/chat.ts';

type ProposalKind = 'proposal' | 'skill-proposal' | 'session-proposal';
export interface PendingProposal { kind: ProposalKind; id: string; createdAt: number }

/**
 * What a session proposed that still waits for the user (spec 6), oldest first: its routines,
 * skills and sessions that Battuta still keeps, of the modules that are on. One the chat already
 * shows answered (a moment before the list catches up) does not count: the line never takes the
 * user to a card with nothing to press. While a list is not read yet (or could not be read), its
 * cards in the chat still offer their buttons, so the line counts the ones the chat shows waiting,
 * in the chat's order and before the rest. Line and cards answer the same question.
 */
export function pendingProposals(sessionId: string, items: readonly ChatItem[]): PendingProposal[] {
  const isProposal = (i: ChatItem): i is Extract<ChatItem, { kind: ProposalKind }> => i.kind === 'proposal' || i.kind === 'skill-proposal' || i.kind === 'session-proposal';
  const answered = new Set(items.filter((i) => isProposal(i) && i.status !== 'waiting').map((i) => `${i.kind}:${i.id}`));
  const out: PendingProposal[] = [];
  const add = (kind: ProposalKind, list: readonly { id: string; sessionId: string; createdAt: number }[] | null | undefined) => {
    // Not read: as the card sees it. The chat's position stands in for the time (any real one is later).
    // A card drawn again from the transcript waits for the list, as the card does.
    if (!list) { items.forEach((i, at) => { if (i.kind === kind && i.status === 'waiting' && !i.restored) out.push({ kind, id: i.id, createdAt: at }); }); return; }
    for (const p of list) if (p.sessionId === sessionId && !answered.has(`${kind}:${p.id}`)) out.push({ kind, id: p.id, createdAt: p.createdAt });
  };
  if (isOn('routines')) add('proposal', routinesView.value.proposals);
  if (isOn('library')) add('skill-proposal', libraryView.value?.proposals);
  add('session-proposal', sessionProposals.value);
  return out.sort((a, b) => a.createdAt - b.createdAt);
}

/** A proposal lost in a restart: where its card is in the chat, and how the message names it. */
export interface LostProposal { id: string; at: number; name: string }

/**
 * What this session proposed, never answered, and Battuta no longer has (it restarted): the cards
 * drawn again from the transcript with their mark, still waiting, that the list read now does not
 * keep for this session. Not one the session proposed again later under the same name (a newer
 * card of its kind took its place). A list not read yet says nothing; a module off has nothing to
 * ask again for.
 */
export function lostCards(sessionId: string, items: readonly ChatItem[]): LostProposal[] {
  const out: LostProposal[] = [];
  const keyOf = (i: ChatItem): string | null => (i.kind === 'session-proposal' ? `s:${i.draft.name ?? i.draft.prompt}` : i.kind === 'skill-proposal' ? `k:${i.skill.name}` : null);
  const lastOf = new Map<string, number>();
  items.forEach((i, at) => { const k = keyOf(i); if (k) lastOf.set(k, at); });
  items.forEach((i, at) => {
    if ((i.kind !== 'session-proposal' && i.kind !== 'skill-proposal') || i.restored !== 'transcript' || i.status !== 'waiting') return;
    if (lastOf.get(keyOf(i)!) !== at) return;
    if (i.kind === 'session-proposal') {
      const list = sessionProposals.value;
      if (list && !list.some((p) => p.id === i.id && p.sessionId === sessionId)) out.push({ id: i.id, at, name: proposalName(i) });
      return;
    }
    const v = libraryView.value;
    if (!isOn('library') || (i.skill.recipe && !isOn('recipes')) || !v || v.proposals.some((p) => p.id === i.id && p.sessionId === sessionId)) return;
    out.push({ id: i.id, at, name: skillProposalName(i.skill) });
  });
  return out;
}

/**
 * The lost ones «Pedir de nuevo» still asks for: those after the last time it was asked, and not
 * one the message that resumed the session after the restart already named.
 */
export function lostProposals(sessionId: string, items: readonly ChatItem[]): LostProposal[] {
  let asked = -1;
  const told: { at: number; text: string }[] = [];
  items.forEach((i, at) => {
    if (i.kind !== 'user') return;
    if (ASKED.some((p) => i.text.startsWith(p))) asked = at;
    // A manual «Seguir» goes as the person's own message: only its text tells.
    else if (TOLD.some((p) => i.text.includes(p))) told.push({ at, text: i.text });
  });
  return lostCards(sessionId, items).filter((p) => p.at > asked && !told.some((m) => m.at > p.at && m.text.includes(`«${p.name}»`)));
}

/** Where the paragraph of the message that resumed it after a restart starts, in each language. */
const TOLD = (['es', 'en'] as const).flatMap((lang) => (['engine.lostProposalsOne', 'engine.lostProposalsMany'] as const).map((k) => {
  const tpl = makeT(lang)(k);
  return tpl.slice(0, tpl.indexOf('{list}'));
})).filter(Boolean);

/** Where each language's «Pedir de nuevo» message starts, to see it was already sent. */
const ASKED = (['es', 'en'] as const).flatMap((lang) => (['session.askAgainOne', 'session.askAgainMany'] as const).map((k) => {
  const tpl = makeT(lang)(k);
  return tpl.slice(0, tpl.indexOf('{list}'));
})).filter(Boolean);
