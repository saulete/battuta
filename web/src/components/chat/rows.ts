import type { ChatItem } from '../../../../src/shared/chat.ts';
import { proposalToolKind, proposalCardId } from '../../../../src/shared/proposal-cards.ts';
import { shownFileOf } from '../../../../src/shared/show-file.ts';
import { isSubagent, showsEdit, viewOf } from '../../../../src/shared/tool-view.ts';
import type { Thinking, Tool } from './chat-types.ts';

export type Row = { kind: 'item'; item: ChatItem; turn?: Extract<ChatItem, { kind: 'turn' }> } | { kind: 'group'; id: string; tools: Tool[]; members: (Tool | Thinking)[] };

/**
 * Consecutive tool calls (two or more, none waiting for an answer) become one folded row; a turn's cost
 * goes to its last answer. A task drawn on its call's row (`linked`) is left out, and does not split a run.
 * `plain` (no development tools, the Office profile): a single call and a change to a file fold too, so
 * what is seen is the line in words and the code only once it is unfolded.
 */
export function rows(items: ChatItem[], linked: ReadonlySet<string> = new Set(), plain = false): Row[] {
  const out: Row[] = [];
  // Each proposal's card by id, and which kinds have one.
  const cards = new Set<string>();
  const kinds = new Set<string>();
  for (const i of items) if (i.kind === 'proposal' || i.kind === 'skill-proposal' || i.kind === 'session-proposal') { cards.add(i.id); kinds.add(i.kind); }
  let run: Tool[] = [];
  // The run's calls with the reasoning between them, in order.
  let members: (Tool | Thinking)[] = [];
  const flush = () => {
    // Reasoning after the run's last call is not inside it: it goes after the run, on its own line.
    let end = members.length;
    while (end > 0 && members[end - 1]!.kind === 'thinking') end--;
    const inside = members.slice(0, end);
    if (run.length >= (plain ? 1 : 2)) out.push({ kind: 'group', id: `g-${run[0]!.id}`, tools: run, members: inside });
    else for (const x of inside) out.push({ kind: 'item', item: x });
    for (const x of members.slice(end)) out.push({ kind: 'item', item: x });
    run = [];
    members = [];
  };
  for (const it of items) {
    if (it.kind === 'tool' && it.parentToolUseId) continue;
    // The proposal's own card says it all: the raw call to Battuta's tool is not shown. A finished
    // call goes with its own card (by its mark); one still running, with any of its kind.
    if (it.kind === 'tool' && proposalToolKind(it.name)) {
      const id = proposalCardId(it);
      if (id ? cards.has(id) : !it.result && kinds.has(proposalToolKind(it.name)!)) continue;
    }
    // A file the session showed is a card of its own, never folded into a row of calls.
    if (it.kind === 'tool' && !isSubagent(viewOf(it)) && (plain || !showsEdit(viewOf(it))) && !shownFileOf(it)) { run.push(it); members.push(it); continue; }
    // Reasoning stays in its place: inside a run of calls it goes with them (never splitting it), else
    // on its own line. An empty one (only its signature) draws nothing.
    if (it.kind === 'thinking') {
      if (!it.text.trim()) continue;
      if (run.length) members.push(it); else out.push({ kind: 'item', item: it });
      continue;
    }
    if (it.kind === 'task' && linked.has(it.id)) continue;
    flush();
    if (it.kind === 'turn' && it.ok) {
      // The last answer, past any reasoning after it.
      let at = out.length - 1;
      while (at >= 0 && out[at]!.kind === 'item' && (out[at] as { item: ChatItem }).item.kind === 'thinking') at--;
      const last = out[at];
      if (last?.kind === 'item' && last.item.kind === 'assistant') { last.turn = it; continue; }
    }
    out.push({ kind: 'item', item: it });
  }
  flush();
  return out;
}
