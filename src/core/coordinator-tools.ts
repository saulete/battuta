import { z } from 'zod';
import type { BattutaTool } from '../engine/engine.ts';
import type { SessionSummary } from '../shared/api.ts';
import type { CoordinatorCap } from './coordinator-cap.ts';
import type { PeerNow, SendResult } from './sessions.ts';

/** What every session is told (spec 6): how a coordinator session talks to those that answer to it. */
const SEND_BASE = 'When sessions answer to this one (their answers reach you as messages «La sesión X (que te responde) ha terminado»), you can give them instructions with Battuta\'s tool send_to_session (load it with ToolSearch "select:mcp__battuta__send_to_session" if it is not loaded). Do not answer a session when you have nothing new to ask of it.';
/** With its team on, the coordinator does answer its daughters' requests; without it, they are the user's (spec 6, phase 3). */
export function sendToSessionNote(team: boolean): string {
  return team
    ? `${SEND_BASE} You answer the permission requests, questions and plans of the sessions you created with answer_ask, and you close or archive them with close_session and archive_session; never answer or end a session you did not create.`
    : `${SEND_BASE} Never answer its permission requests: they are the user\'s.`;
}
export const SEND_TO_SESSION_NOTE = sendToSessionNote(false);

const Args = z.object({ to: z.string().max(300).optional(), text: z.string().max(20_000).optional(), when: z.enum(['after', 'now']).optional() });

export interface SendToSessionDeps {
  /** This session as Battuta sees it now, or null. */
  me: () => SessionSummary | null;
  /** Battuta's sessions (open and closed). */
  list: () => SessionSummary[];
  /** `when`: «after» waits for its turn to end; «now» goes into its running turn when it can (spec 6). */
  send: (id: string, text: string, from: string, when: 'now' | 'after') => Promise<SendResult | void>;
  cap: CoordinatorCap;
  /** The copies of what the user wrote to those that answer to it (only those that still do). */
  takeCopies: () => { name: string; text: string }[];
  /** The clock that says how long a daughter has had no news. */
  now?: () => number;
}

/**
 * send_to_session (spec 6): a coordinator session writes to an open session that answers
 * to it, without the user in between. Offered to every session (tools are fixed when the process
 * starts and a session may start coordinating halfway); with none answering to it, it says so and
 * does nothing. While that session works, the message waits for its turn to end; with `when: "now"`
 * it goes into that turn, as the person's «Ahora», unless something keeps it out (Sessions.send says
 * what). Each message counts for the cap; at the cap it is refused, never queued unseen.
 */
export function sendToSessionTool(d: SendToSessionDeps): BattutaTool {
  return {
    name: 'send_to_session',
    description: 'Sends a message to a Battuta session that answers to this one (a session launched or hooked with «Responde a» this one). `to`: its name (as in «La sesión «X» (que te responde)») or its id. `text`: the instruction, complete enough to act on. `when`: "after" (the default) waits until its turn ends if it is working; "now" goes into its running turn at the next pause, as the user\'s «Ahora» (Claude Code may cut that turn for it), only for what cannot wait (stop at a safe point, correct before going on). A "now" waits as "after" when the session waits for the user, was stopped, is under the plan limit, Battuta is about to restart, or another "now" already went into this stretch of its work: the answer says which. Without `to` and `text`, lists the sessions that answer to you. There is a cap on messages between you and them without the user (your messages and their answers count): at the cap nothing is sent until the user says «Seguir» in Battuta. Do not answer a session when you have nothing new to ask of it.',
    shape: Args.shape,
    run: async (args) => {
      const a = Args.safeParse(args);
      if (!a.success) return { text: '`to` is the name or id of a session that answers to you; `text` is the message (up to 20,000 characters); `when` is "after" or "now".', isError: true };
      const me = d.me();
      if (!me || me.status !== 'open' || me.origin === 'routine') return { text: 'Only an open session of Battuta (not a routine\'s run) can write to the sessions that answer to it.', isError: true };
      const mine = d.list().filter((x) => x.parentId === me.id && x.status === 'open');
      const names = mine.map((x) => `«${x.name}» (${x.id})`).join(', ');
      if (!mine.length) return 'No session answers to you, so nothing was sent.';
      if (!a.data.to?.trim() && !a.data.text?.trim()) return listing(me, mine, (d.now ?? Date.now)());
      const to = a.data.to?.trim() ?? '';
      const text = a.data.text?.trim() ?? '';
      if (!text) return { text: '`text` is empty: write the message.', isError: true };
      const byId = mine.find((x) => x.id === to);
      const byName = mine.filter((x) => x.name === to);
      if (!byId && byName.length > 1) return { text: `More than one session answering to you is called «${to}»: use its id. ${names}.`, isError: true };
      const target = byId ?? byName[0];
      if (!target) return { text: `No open session answering to you is «${to}». Sessions that answer to you: ${names}.`, isError: true };
      if (target.state === 'orphan' || target.alsoOutside) return { text: `«${target.name}» is open outside Battuta now: a message would not reach it. Nothing was sent.`, isError: true };
      const first = heldByRestart(target);
      // Spent before the send, so nothing that lands meanwhile (a forwarded answer) takes it past the cap; given back if it fails.
      if (!d.cap.spend(me.id)) return { text: `The cap is reached: ${d.cap.max} messages between you and the sessions that answer to you without the user. Nothing was sent. It waits for the user, who goes on with «Seguir» in Battuta; tell the user in one line.`, isError: true };
      let sent: SendResult | void;
      try {
        sent = await d.send(target.id, text, me.name, a.data.when ?? 'after');
      } catch (e) {
        d.cap.refund(me.id);
        return { text: `«${target.name}» could not take it (${e instanceof Error ? e.message : 'error'}). Nothing was sent.`, isError: true };
      }
      const left = Math.max(0, d.cap.max - (d.cap.view()[me.id]?.sent ?? 0));
      const copies = d.takeCopies();
      const also = copies.length ? ` Meanwhile the user wrote to the sessions that answer to you:\n${copies.map((c) => `- To «${c.name}»: ${c.text}`).join('\n')}` : '';
      // The plan limit holds the queue (spec 6): said as such, not as sent now.
      const limited = d.list().find((x) => x.id === target.id)?.queue.some((q) => q.held && q.heldBy === 'limit') ?? false;
      const peerNow = sent ? sent.peerNow : undefined;
      const when = peerNow ? NOW_SAID[peerNow] : limited ? NOW_SAID.limit : target.state === 'running' || target.state === 'starting' || target.state === 'requires_action' ? 'after its turn' : 'now';
      const before = first ? ` ${first} earlier ${first === 1 ? 'message' : 'messages'} held by the restart ${limited ? 'wait' : 'went'} first, in the same message.` : '';
      return `Sent to «${target.name}» (${when}).${before} ${left} of ${d.cap.max} messages left before the cap.${also}`;
    },
  };
}

/** How a «now» went, said to the coordinator (spec 6). */
const NOW_SAID: Record<PeerNow, string> = {
  joined: 'now, into its running turn',
  pending: 'after its turn: it waits for the user to answer a request, which only the user answers',
  once: 'after its turn: one «now» already went into this stretch of its work',
  stopped: 'held: the user stopped it; it goes when the user decides',
  limit: 'held by the plan limit; it goes by itself when the limit ends',
  closing: 'waits: Battuta is getting ready to restart; it goes if the restart is cancelled, or with the next message it gets after the restart',
};

/** What the restart held in a session's queue that came from another session: it goes with the next message it gets. */
const heldByRestart = (s: SessionSummary) => s.queue.filter((q) => q.held && q.heldBy === 'restart' && q.from).length;

/**
 * How each session that answers to `me` is now (spec 6), so that after a restart the coordinator
 * knows what to ask again: the model cannot see the context panel. A turn is said to be cut only
 * when Battuta knows it was; otherwise it is idle.
 */
function listing(me: SessionSummary, mine: SessionSummary[], at: number): string {
  const state = (x: SessionSummary) => {
    if (x.state === 'orphan' || x.alsoOutside) return 'open outside Battuta; a message would not reach it';
    if (x.state === 'requires_action') return 'waiting for the user';
    if (x.state === 'running' || x.state === 'starting') return 'working';
    if (x.interrupted != null) return 'turn cut by a restart; it goes on when it gets a message';
    return 'idle';
  };
  const signals = (x: SessionSummary): string[] => [
    ...(x.quietSince !== undefined ? [`no news for ${Math.max(1, Math.floor((at - x.quietSince) / 60_000))} min`] : []),
    ...(x.failStreak !== undefined ? [`failing: ${x.failStreak} tool errors in a row`] : []),
  ];
  const rows = mine.map((x) => {
    const notes = signals(x);
    const note = notes.length ? `; ${notes.join('; ')}` : '';
    const held = heldByRestart(x);
    const extra = held ? `; ${held} earlier ${held === 1 ? 'message' : 'messages'} held by the restart, which go first with your next message` : '';
    return `- «${x.name}» (${x.id}): ${state(x)}${note}${extra}`;
  });
  const from = (held: boolean) => [...new Set(me.queue.filter((q) => q.from && (held ? q.held && q.heldBy === 'restart' : !q.held)).map((q) => `«${q.from}»`))].join(', ');
  const soon = from(false);
  const later = from(true);
  const own = (soon ? `\nAnswers waiting in your own queue, which reach you when this turn ends: from ${soon}.` : '')
    + (later ? `\nAnswers the restart held in your own queue, which reach you with the next message you get: from ${later}.` : '');
  return `Sessions that answer to you:\n${rows.join('\n')}${own}`;
}
