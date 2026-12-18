import type { SessionIo } from './core.ts';
import type { Live, Queued } from './live.ts';

/**
 * The queue of a session (spec 6): what waits «Al acabar», what holds it (a stop, the plan limit,
 * the cap, a restart, a coordinator outside Battuta) and what lets it go. Each step takes the live
 * session and what it uses of the manager; the manager stays the door.
 */
export type QueueIo = Pick<SessionIo, 'd' | 'live' | 'stopping' | 'save' | 'saveSoon' | 'publishSummary' | 'ensureHandle' | 'writeOut' | 'assistants'>;

/**
 * Into the queue at its place of arrival, before what came after it: a message decided again once its
 * start was refused (its assistant turned off meanwhile) keeps its place. `before`: the ids waiting
 * when it arrived; without it, at the end.
 */
export function queueInArrival(l: Live, item: Queued, before?: ReadonlySet<string>): void {
  const at = before ? l.queue.findIndex((q) => !before.has(q.id)) : -1;
  if (at < 0) l.queue.push(item);
  else l.queue.splice(at, 0, item);
}

/** Held for a reason a stop does not change: the cap («Seguir») and a coordinator outside Battuta (it goes when it is back). */
export const keepsItsHold = (q: Queued) => q.heldBy === 'cap' || q.heldBy === 'outside';

/**
 * The coordinator is Battuta's alone again (what was outside closed): the answers held «outside»
 * wait as «Al acabar» and go now if it is quiet, or when its turn ends. True if any was held.
 */
export function unholdOutside(l: Live, io: QueueIo): boolean {
  if (!l.queue.some((q) => q.heldBy === 'outside')) return false;
  for (const q of l.queue) if (q.heldBy === 'outside') { q.held = false; delete q.heldBy; }
  void io.saveSoon();
  io.publishSummary(l);
  return true;
}

/**
 * What outside Battuta kept from it closed: what waits in its queue goes, if it is quiet, nothing
 * keeps it from Battuta and Battuta is open to new work (else `reopened` or its turn's end send it).
 * As any message it gets (spec 6), what the restart held from other sessions goes first with it.
 */
export function wakeQueue(l: Live, io: QueueIo): void {
  const busy = l.state === 'running' || l.state === 'requires_action' || l.state === 'starting';
  if (busy || l.ending || l.record.status !== 'open' || l.orphanPid || l.alsoOutside || io.d.closedToNew?.() || !l.queue.some((q) => !q.held)) return;
  if (!io.stopping() && unholdRestart(l, { sessions: true })) { void io.save(); io.publishSummary(l); }
  void io.ensureHandle(l, true).then(() => flushAfter(l, io)).catch(() => {});
}

/**
 * What the restart held goes back to waiting «Al acabar» (spec 6): `sessions`, what came from
 * another session (an instruction of its coordinator, an answer to it); `user`, what the user
 * queued. Neither saves nor sends; returns how many. Only `heldBy: 'restart'`: what «Detener», the
 * limit or the cap held, or a reason this Battuta does not know, stays.
 */
export function unholdRestart(l: Live, kinds: { sessions?: boolean; user?: boolean }): number {
  let n = 0;
  for (const q of l.queue) {
    if (!q.held || q.heldBy !== 'restart' || !(q.from ? kinds.sessions : kinds.user)) continue;
    q.held = false;
    delete q.heldBy;
    n++;
  }
  return n;
}

/**
 * What the restart held goes back to waiting (spec 6), as `unholdRestart`, saved and shown; and if
 * the session is quiet with a process, it goes now. Returns how many.
 */
export function releaseRestart(l: Live, kinds: { sessions?: boolean; user?: boolean }, io: QueueIo): number {
  const n = unholdRestart(l, kinds);
  if (!n) return 0;
  void io.save();
  io.publishSummary(l);
  const busy = l.state === 'running' || l.state === 'requires_action' || l.state === 'starting';
  if (!busy && l.handle && !l.ending) flushAfter(l, io);
  return n;
}

/** «Seguir» (spec 6): what the cap held in a coordinator's queue goes, as «Al acabar» would have. */
export function releaseCap(l: Live, io: QueueIo): void {
  if (!l.queue.some((q) => q.heldBy === 'cap')) return;
  for (const q of l.queue) if (q.heldBy === 'cap') { q.held = false; delete q.heldBy; }
  void io.saveSoon();
  io.publishSummary(l);
  const busy = l.state === 'running' || l.state === 'requires_action' || l.state === 'starting';
  if (!busy && !l.ending && l.record.status === 'open' && !l.orphanPid && !l.alsoOutside) void io.ensureHandle(l, true).then(() => flushAfter(l, io)).catch(() => {});
}

/**
 * The limit stops holding this queue: the session moved to another provider, which does not spend
 * Claude's plan (spec 6). Called from `setModel`; what waited goes with the new provider.
 */
export function unholdLimit(l: Live, io: QueueIo): void {
  if (!l.queue.some((q) => q.heldBy === 'limit')) return;
  for (const q of l.queue) if (q.heldBy === 'limit') { q.held = false; delete q.heldBy; }
  void io.saveSoon();
  io.publishSummary(l);
  const busy = l.state === 'running' || l.state === 'requires_action' || l.state === 'starting';
  if (!busy && !l.ending && l.record.status === 'open' && !l.orphanPid) void io.ensureHandle(l, true).then(() => flushAfter(l, io)).catch(() => {});
}

/** The limit ended: what it held goes, session by session, as «Al acabar» would have. */
export function releaseLimit(io: QueueIo): void {
  for (const l of io.live.values()) {
    if (l.ending || l.alsoOutside || !l.queue.some((q) => q.heldBy === 'limit')) continue;
    for (const q of l.queue) if (q.heldBy === 'limit') { q.held = false; delete q.heldBy; }
    void io.saveSoon();
    io.publishSummary(l);
    const busy = l.state === 'running' || l.state === 'requires_action' || l.state === 'starting';
    if (!busy && l.record.status === 'open' && !l.orphanPid) void io.ensureHandle(l, true).then(() => flushAfter(l, io)).catch(() => {});
  }
}

/**
 * What the person wrote is never held by a limit: a queue saved before that, with the
 * person's messages «Retenido por límite», lets them go; those of other sessions and Battuta's stay.
 */
export function releasePersonLimit(io: QueueIo): void {
  const mine = (q: Queued) => q.heldBy === 'limit' && !q.from && !q.battuta;
  for (const l of io.live.values()) {
    if (l.ending || l.alsoOutside || !l.queue.some(mine)) continue;
    for (const q of l.queue) if (mine(q)) { q.held = false; delete q.heldBy; }
    void io.saveSoon();
    io.publishSummary(l);
    const busy = l.state === 'running' || l.state === 'requires_action' || l.state === 'starting';
    if (!busy && l.record.status === 'open' && !l.orphanPid) void io.ensureHandle(l, true).then(() => flushAfter(l, io)).catch(() => {});
  }
}

/**
 * «Enviar ahora» on a queued message while Battuta measures or summarises the session (spec 6): it
 * stays in its place, no longer held, and goes in its order when that ends. True if so.
 */
export function waitsInPlace(l: Live, q: Queued): boolean {
  if (!l.contextHold) return false;
  q.held = false;
  delete q.heldBy;
  return true;
}

/** After a turn: the "Al acabar" messages go out together, unless the turn was stopped. */
export function flushAfter(l: Live, io: QueueIo): void {
  // Closing: the queue goes back to the box as a draft, never into the process that is going.
  if (l.ending) return;
  // Battuta measures or summarises the session (spec 6, «Tamaño máximo»): all waits, a stop too,
  // and goes when it is done (context-limit/ calls this again).
  if (l.contextHold) return;
  if (l.interrupted || l.alsoOutside) {
    // Stopped: what was waiting is held until the user decides, even if queued after Stop.
    l.interrupted = false;
    if (l.queue.some((q) => !q.held)) {
      for (const q of l.queue) if (!keepsItsHold(q)) { q.held = true; q.heldBy = 'stop'; }
      void io.saveSoon();
      io.publishSummary(l);
    }
    return;
  }
  if (!l.handle) return;
  // A turn took the place of the one that ended: the queue goes after that one, not into it.
  if (l.successorPending) return;
  // Another provider waits for this process to go (a background task keeps it): what waits
  // «Al acabar» goes with the new one, never with the old.
  if (l.relaunch === 'provider') return;
  const ready = l.queue.filter((q) => !q.held);
  if (!ready.length) return;
  // Closed to new work: it waits, and goes when it opens again (`reopened`).
  if (io.d.closedToNew?.()) return;
  // The plan limit: what waits is held «Retenido por límite» and goes by itself when it ends (spec 6).
  // It is Claude's plan, so only a Claude session waits: another provider's queue keeps going (6.22).
  // What the person wrote is tried: if the limit is real, the turn fails at once and its
  // notice holds again with the right date. What other sessions and Battuta send waits.
  let going = ready;
  if (io.assistants.planHolds(l)) {
    const waits = ready.filter((q) => q.from || q.battuta);
    for (const q of waits) { q.held = true; q.heldBy = 'limit'; }
    going = ready.filter((q) => !q.from && !q.battuta);
    if (!going.length) {
      void io.saveSoon();
      io.publishSummary(l);
      return;
    }
  }
  l.queue = l.queue.filter((q) => !going.includes(q));
  // The engine is about to receive them: if the disk still had them after a cut, they would be sent twice.
  void io.save();
  // Who they come from (spec 6): all from sessions that answer to it, under their names; with
  // anything of the user's in the batch, as the user's (each forwarded answer names its session).
  const from = going.every((q) => q.from) ? [...new Set(going.map((q) => q.from!))].join(', ') : undefined;
  io.writeOut(l, l.handle, going.map((q) => q.text).join('\n\n'), from, going.every((q) => q.battuta), going.filter((q) => !q.from && !q.battuta).map((q) => q.text), 'after');
  io.publishSummary(l);
}
