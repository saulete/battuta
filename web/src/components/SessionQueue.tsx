import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { RefObject } from 'preact';
import { signal } from '@preact/signals';
import type { VNode } from 'preact';
import type { SessionSummary } from '../../../src/shared/api.ts';
import { api, ApiError } from '../api.ts';
import { assistantName } from '../assistants.ts';
import { putInBox } from '../catalog.ts';
import { doingText } from '../doing.ts';
import { elapsed } from '../format.ts';
import { when } from '../routines.ts';
import { appState, chatAnchor, now, revealTool, t } from '../store.ts';
import { showToast } from '../toast.ts';
import { limitReached } from '../usage.ts';
import { Button, IconButton, PillToggle, StatusBadge } from '../design/primitives.tsx';

/**
 * Whether the row of the call `id` is in sight in this pane's chat: watched while it is there (the
 * chat draws it a moment later, or again); false where the page cannot tell.
 */
/** The row of a call in the chat, by its id. */
const callRow = (root: ParentNode, id: string): HTMLElement | null =>
  typeof CSS !== 'undefined' && CSS.escape
    ? root.querySelector<HTMLElement>(`.chat [data-tool-id="${CSS.escape(id)}"]`)
    : [...root.querySelectorAll<HTMLElement>('.chat [data-tool-id]')].find((x) => x.dataset.toolId === id) ?? null;

/** Half or more of `el` within the chat's box, measured now; false where nothing is laid out. */
function inChat(el: Element): boolean {
  const r = el.getBoundingClientRect();
  const c = (el.closest('.chat') ?? el.parentElement)?.getBoundingClientRect();
  if (!c || !r.height || !c.height) return false;
  return Math.min(r.bottom, c.bottom) - Math.max(r.top, c.top) >= r.height / 2;
}

function useCallInSight(anchor: RefObject<HTMLElement | null>, id: string | undefined): boolean {
  // Which call is in sight: a new call, or its row drawn again, is measured at once, never shown
  // with its description for a moment while the observer has not said yet.
  const [seenFor, setSeenFor] = useState<string | null>(null);
  useLayoutEffect(() => {
    if (!id || typeof IntersectionObserver === 'undefined' || typeof MutationObserver === 'undefined') return;
    // The chat's body is there from the start; the chat inside it may be drawn a moment later.
    const body = anchor.current?.closest('.bt-session-pane')?.querySelector<HTMLElement>('.bt-session-chat-body');
    if (!body) return;
    let watched: Element | null = null;
    // Clipped by the chat's own scroll, so the page's viewport is root enough.
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.target === watched) setSeenFor(e.isIntersecting && e.intersectionRatio >= 0.5 ? id : null);
    }, { threshold: [0, 0.5, 1] });
    const look = () => {
      if (watched?.isConnected) return;
      const row = callRow(body, id);
      // Its head line: an unfolded row taller than the chat is still in sight by it.
      const el = row?.querySelector('.tool-row, .agent-head, .edit-head') ?? row;
      if (el === watched) return;
      if (watched) io.unobserve(watched);
      watched = el;
      setSeenFor(el && inChat(el) ? id : null);
      if (el) io.observe(el);
    };
    look();
    const mo = new MutationObserver(look);
    mo.observe(body, { childList: true, subtree: true });
    return () => { io.disconnect(); mo.disconnect(); };
  }, [id]);
  return !!id && seenFor === id;
}

/** Open, the queue shows this many messages; «Ver los N» shows the rest. Never a scroll of its own. */
const QUEUE_SHOWN = 3;

/**
 * What happens now, the left of the line next to the box: «Trabajando: … · 0:42» with its beating
 * dot while a turn runs (or starts), the turn stopped with messages held after it; else nothing.
 * While the running command's row is in sight in the chat, it does not say its description again
 * («Trabajando · 4:55»); pressed, it takes the chat to that command and unfolds it.
 */
function WorkPart({ s, stoppedHeld, callInSight }: { s: SessionSummary; stoppedHeld: boolean; callInSight: boolean }): VNode | null {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  if (s.status === 'open' && (s.state === 'running' || s.state === 'starting')) {
    const limit = (s.switchFrom ?? s.provider) === 'claude' ? limitReached.value : null;
    const secs = s.busySince ? Math.max(0, Math.floor((now.value - s.busySince) / 1000)) : null;
    const clock = secs === null ? '' : secs >= 3600 ? elapsed(lang, secs * 1000) : `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
    const call = s.state === 'running' && !limit?.resetsAt ? s.activity?.id : undefined;
    const what = s.state === 'starting'
      ? tr('session.startingLine')
      : limit?.resetsAt ? tr('session.queuedLine', { time: new Intl.DateTimeFormat(lang, { timeStyle: 'short' }).format(limit.resetsAt) })
      : call && callInSight ? tr('state.workingShort')
      : tr('session.workingLine', { what: doingText(s) });
    const inner = (
      <>
        <span class="dot dot-running pulse" aria-hidden="true" />
        <span class="status-work-text" title={what}>{what}</span>
        {clock ? <span class="meta mono status-clock">· {clock}</span> : null}
      </>
    );
    if (s.state === 'starting') return <span class="status-work">{inner}</span>;
    // The same button the whole turn (the focus stays on it when a command ends), pressable while a
    // command runs. Its name leaves the clock out: it would be read out every second.
    const go = () => {
      if (!call) return;
      revealTool.value = { sessionId: s.id, id: call };
      chatAnchor.value = { sessionId: s.id, itemId: call };
    };
    return (
      <button type="button" class="status-work status-work-go" aria-disabled={call ? undefined : 'true'} aria-label={call ? `${what}. ${tr('session.toRunning')}` : what} onClick={go}>
        {inner}
      </button>
    );
  }
  if (stoppedHeld) {
    return (
      <span class="status-work stopped">
        <span class="dot dot-idle" aria-hidden="true" />
        <span class="status-work-text">{tr('session.stoppedLine')}</span>
      </span>
    );
  }
  return null;
}

/** The sessions whose waiting messages are open: the line by the box opens them, the chat draws them. */
const openQueues = signal<ReadonlySet<string>>(new Set());
function setQueueOpen(id: string, on: boolean): void {
  if (openQueues.peek().has(id) === on) return;
  const next = new Set(openQueues.peek());
  if (on) next.add(id); else next.delete(id);
  openQueues.value = next;
}

/** Why a waiting message is held, in words. */
function heldWords(by: 'limit' | 'cap', lang: string): string {
  const tr = t.value;
  return by === 'limit'
    ? tr('session.heldLimit', { when: limitReached.value?.resetsAt ? when(lang as 'es', limitReached.value.resetsAt) : '—' })
    : tr('session.heldCap');
}

/**
 * One line next to the box: what happens now on the left, «N esperan al acabar ▾» on the right.
 * The waiting messages stay folded in it, from the first one (a coordinator gets an answer from each
 * session that answers to it, and the pile must never hide the chat or the box); open, they show at
 * the end of the chat (QueueList), just above the box, so only the chat scrolls in a session.
 */
export function SessionStatus({ s, stoppedHeld }: { s: SessionSummary; stoppedHeld: boolean }) {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const open = openQueues.value.has(s.id);
  const n = s.queue.length;
  const rowRef = useRef<HTMLDivElement>(null);
  // Emptied while open: the next message waits folded, as the first one did.
  useLayoutEffect(() => { if (!n) setQueueOpen(s.id, false); }, [n, s.id]);
  const callInSight = useCallInSight(rowRef, s.status === 'open' && s.state === 'running' ? s.activity?.id : undefined);
  const work = <WorkPart s={s} stoppedHeld={stoppedHeld} callInSight={callInSight} />;
  const busy = s.status === 'open' && (s.state === 'running' || s.state === 'starting');
  if (!n && !busy && !stoppedHeld) return null;
  const held = s.queue.filter((q) => q.held).length;
  const reason = (['limit', 'cap'] as const).find((by) => s.queue.some((q) => q.held && q.heldBy === by));
  const waiting = held === n ? tr(n === 1 ? 'session.queueAllHeld1' : 'session.queueAllHeld', { n }) : tr(n === 1 ? 'session.queueAfter1' : 'session.queueAfter', { n });
  const detail = [held > 0 && held < n ? tr(held === 1 ? 'session.queueHeld1' : 'session.queueHeld', { n: held }) : '', reason ? heldWords(reason, lang) : ''].filter(Boolean).join(' · ');
  const listId = `queue-${s.id}`;
  const toggle = () => {
    setQueueOpen(s.id, !open);
    // Opened: brought into sight at the end of the chat.
    if (!open) requestAnimationFrame(() => document.getElementById(listId)?.scrollIntoView({ block: 'nearest' }));
  };
  return (
    <div class="status-row" ref={rowRef}>
      {work}
      {n > 0 ? (
        <span class="status-queue">
          {detail ? <span class="meta queue-why" title={detail}>{detail}</span> : null}
          <PillToggle class="queue-toggle" tone={held ? 'amber' : 'neutral'} expanded={open} controls={listId} onClick={toggle}>
            {waiting}
          </PillToggle>
        </span>
      ) : null}
    </div>
  );
}

/**
 * The waiting messages, open, at the end of the chat: in its scroll (never one of their own), so the
 * chat keeps its height whatever they are. The first three and «Ver los N» for the rest; each in one
 * line cut with «…» (shown whole on demand), with every action it had: Editar, ✕, and «Enviar ahora»
 * and «Descartar» for the held ones, each saying why it is held.
 */
/** Why «Enviar ahora» was refused: its assistant off (it stays where it was), or what failed. */
function sendNowRefused(e: unknown, s: SessionSummary, tr: typeof t.value): string {
  if (e instanceof ApiError && e.message === 'assistant-unavailable') return tr('session.assistantOffNote', { assistant: assistantName(s) });
  return tr('files.failed', { detail: e instanceof ApiError ? e.message : '' });
}

export function QueueList({ s }: { s: SessionSummary }) {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const open = openQueues.value.has(s.id);
  const [all, setAll] = useState(false);
  const [whole, setWhole] = useState<ReadonlySet<string>>(new Set());
  const n = s.queue.length;
  const listRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<Element | null>(null);
  // The focus is on a card of the list (its button may go with the card).
  const focusIn = useRef(false);
  const seen = useRef(n);
  useLayoutEffect(() => {
    if (listRef.current) paneRef.current = listRef.current.closest('.bt-session-pane');
  });
  // Folded again: the first three next time.
  useLayoutEffect(() => { if (!open) setAll(false); }, [open]);
  // «Ver los N» goes with its press: the focus to the first message it brought, once drawn.
  const focusMore = useRef(false);
  useLayoutEffect(() => {
    if (!all || !focusMore.current) return;
    focusMore.current = false;
    listRef.current?.querySelectorAll<HTMLElement>('.queue-card')[QUEUE_SHOWN]?.querySelector<HTMLElement>('button')?.focus();
  }, [all]);
  useLayoutEffect(() => {
    if (n === seen.current) return;
    seen.current = n;
    // The card with the focus went: the focus goes to the line, or to the box when nothing is left.
    const at = document.activeElement;
    if (focusIn.current && (!at || at === document.body)) {
      focusIn.current = false;
      const to = n ? paneRef.current?.querySelector<HTMLElement>('.status-row .queue-toggle') : paneRef.current?.querySelector<HTMLElement>('textarea.bt-composer-textarea');
      to?.focus();
    }
  }, [n]);
  if (!open || !n) return null;
  const listId = `queue-${s.id}`;
  const shown = all ? s.queue : s.queue.slice(0, QUEUE_SHOWN);
  const flip = (id: string) => setWhole((cur) => {
    const next = new Set(cur);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const seeAll = () => {
    focusMore.current = true;
    setAll(true);
  };
  return (
    <div
      ref={listRef}
      class="queue-list"
      id={listId}
      onFocusIn={() => { focusIn.current = true; }}
      onFocusOut={(e) => {
        const to = e.relatedTarget as Node | null;
        const from = e.target as Element;
        // Elsewhere on purpose: forgotten. Its button gone with its card: kept, so the focus is put back.
        if (to ? !e.currentTarget.contains(to) : true) queueMicrotask(() => { if (to || from.isConnected) focusIn.current = false; });
      }}
    >{shown.map((q) => (
      <div key={q.id} class="panel queue-card">
        {q.held ? <StatusBadge tone="amber">{q.heldBy === 'limit' || q.heldBy === 'cap' ? heldWords(q.heldBy, lang) : tr(q.heldBy === 'restart' ? 'session.heldRestart' : q.heldBy === 'outside' ? 'session.heldOutside' : 'session.held')}</StatusBadge> : null}
        {/* One line cut with «…»; its toggle (or a press on it) shows it whole, and folds it again. */}
        <span class={`queue-text${whole.has(q.id) ? ' is-whole' : ''}`} onClick={() => flip(q.id)}>{q.text}</span>
        <IconButton icon={whole.has(q.id) ? 'chevron-up' : 'chevron-down'} class="queue-whole" label={tr(whole.has(q.id) ? 'session.queueFoldOne' : 'session.queueWhole')} expanded={whole.has(q.id)} onClick={() => flip(q.id)} />
        {/* Held for a coordinator outside Battuta: it goes by itself when it is back; sent now, it would be refused. */}
        {q.held && q.heldBy !== 'outside' && <Button variant="primary" type="button" onClick={() => void api.sendQueued(s.id, q.id).then((r) => { if (r?.notSaved) showToast(tr('session.queueChangeNotSaved')); }, (e: unknown) => showToast(sendNowRefused(e, s, tr)))}>{tr('session.sendNow')}</Button>}
        {!q.from && !q.battuta && <Button variant="ghost" type="button" onClick={() => void api.discardQueued(s.id, q.id).then((r) => { void putInBox(s.id, q.text); showToast(tr(r?.notSaved ? 'session.queueChangeNotSaved' : 'session.backToBox')); })}>{tr('session.editMessage')}</Button>}
        {q.held
          ? <Button variant="ghost" type="button" onClick={() => void api.discardQueued(s.id, q.id).then((r) => showToast(tr(r?.notSaved ? 'session.queueChangeNotSaved' : 'session.discarded')))}>{tr('session.discard')}</Button>
          : <IconButton icon="close" label={tr('session.removeQueued')} onClick={() => void api.discardQueued(s.id, q.id).then((r) => showToast(tr(r?.notSaved ? 'session.queueChangeNotSaved' : 'session.discarded')))} />}
      </div>
    ))}
    {shown.length < n ? <Button variant="link" class="queue-more" type="button" onClick={seeAll}>{tr('session.queueSeeAll', { n })}</Button> : null}
    </div>
  );
}
