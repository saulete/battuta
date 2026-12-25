import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { t, chatAnchor, revealTool } from '../../store.ts';
import type { ChatItem } from '../../../../src/shared/chat.ts';
import type { AskView } from '../../../../src/shared/api.ts';
import { Button } from '../../design/primitives.tsx';
import { linkTasks } from '../../command-tasks.ts';
import { isOn } from '../../modules.ts';
import type { ProposalItem } from './chat-types.ts';
import { rows } from './rows.ts';
import { ToolGroup } from './ToolGroup.tsx';
import { Item } from './Item.tsx';
import { hidesData } from './chat-shared.ts';
import { ChatFind } from './ChatFind.tsx';
import { ChatMap } from './ChatMap.tsx';

/** How many items are shown at first; «Ver mensajes anteriores» shows more (spec 6). */
const PAGE = 150;
/** How close to the bottom counts as being at the bottom. */
const BOTTOM_PX = 40;

/** The light on a proposal's card the line took the chat to, one timer per card. */
const flashTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

/** The chat, stuck to the bottom while the user is at the bottom. `tail` goes after the last message. */
export function ChatView({ items, cwd, projectPath, sessionId, asks, model = null, provider, onAnswered, renderProposal, tail, loading = false, asksElsewhere = false, find = false }: { /** The session's own chat: «Buscar en el chat» (⌘F) and the conversation's map. */ find?: boolean; items: ChatItem[]; cwd: string; projectPath?: string; sessionId: string; asks: AskView[]; model?: string | null; provider?: string; onAnswered?: () => void; /** A waiting permission is answered on a card outside this chat (a trial's): not drawn again here. */ asksElsewhere?: boolean; /** A builder's own card for a routine proposal, instead of the usual one. */ renderProposal?: (item: ProposalItem) => ComponentChildren; tail?: ComponentChildren; /** The chat is still being read: an anchor waits for it. */ loading?: boolean }) {
  const tr = t.value;
  const ref = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  /** The last scroll position and sizes we set or saw: a layout change is not the person leaving the bottom. */
  const lastTop = useRef(0);
  const lastSize = useRef({ h: 0, sh: 0 });
  const [shown, setShown] = useState(PAGE);
  /**
   * The first row drawn. It stays where it is while messages come in: counted from the end, each new
   * one took the oldest away, the message being read with it, and the chat stopped following its end.
   */
  const start = useRef<number | null>(null);
  /** The rows the search found, for the map: a signal, so typing redraws the bar and the map, not the chat. */
  const hits = useMemo(() => signal<ReadonlySet<number>>(new Set()), []);
  // A subagent's steps are shown inside the card of the call that launched it (spec 6). Both this
  // index and the rows are kept while the items do not change: a streaming chat draws again for
  // every delta, and rebuilding the whole conversation each time is what made a long chat slow.
  const byParent = useMemo(() => {
    const map = new Map<string, ChatItem[]>();
    for (const it of items) if (it.kind === 'tool' && it.parentToolUseId) map.set(it.parentToolUseId, [...(map.get(it.parentToolUseId) ?? []), it]);
    return map;
  }, [items]);
  const pin = (el: HTMLDivElement) => {
    el.scrollTop = el.scrollHeight;
    lastTop.current = el.scrollTop;
    lastSize.current = { h: el.clientHeight, sh: el.scrollHeight };
  };
  useEffect(() => {
    const el = ref.current;
    if (el && atBottom.current) pin(el);
  });
  // What grows without this view drawing again (the «Terminó» card once its worktree is read, an
  // image or a diagram that renders late) and a chat area that shrinks (the composer growing) keep
  // the user at the bottom when that is where they were.
  useEffect(() => {
    const el = ref.current;
    const col = el?.firstElementChild;
    if (!el || !col || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (atBottom.current || el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_PX) {
        atBottom.current = true;
        pin(el);
      } else {
        lastSize.current = { h: el.clientHeight, sh: el.scrollHeight };
      }
    });
    ro.observe(el);
    ro.observe(col);
    return () => ro.disconnect();
  }, []);
  // A task drawn on the row of its call: by the call, and the tasks with no line of their own.
  const links = useMemo(() => linkTasks(items), [items]);
  // Without the development tools (Office), every run of calls folds into its line in words.
  const plain = !isOn('vcs');
  const all = useMemo(() => rows(items, links.linked, plain), [items, links, plain]);
  const wanted = Math.max(0, all.length - shown);
  if (loading || !all.length) start.current = null;
  // Following its end, a whole page of new ones lets the oldest go: a session at work all day does not grow for ever.
  else if (start.current === null || wanted < start.current || (atBottom.current && wanted - start.current > PAGE)) start.current = wanted;
  const from = start.current ?? wanted;
  const drawn = all.length - from;
  // «Ver en el chat» from Activity: scroll to the selected message/call once it is drawn. If it is
  // older than the page shown, show enough to reach it; if it is not there at all, drop the anchor.
  useEffect(() => {
    const a = chatAnchor.value;
    if (!a || a.sessionId !== sessionId) return;
    // Not read yet (from Te toca, after a reload): the anchor waits for the chat, never spent on an empty one.
    if (loading) return;
    const idx = all.findIndex((r) => (r.kind === 'group' ? r.id === a.itemId || r.members.some((t) => t.id === a.itemId) : r.item.id === a.itemId));
    // A proposal with no message of its own (its card waits after the last one) is reached there.
    const tailCard = idx < 0 ? [...(ref.current?.querySelectorAll<HTMLElement>('[data-proposal-id]') ?? [])].find((x) => x.dataset.proposalId === a.itemId) : undefined;
    if (idx < 0 && !tailCard) {
      // Not in this chat: nothing to unfold either.
      if (revealTool.peek()?.id === a.itemId) revealTool.value = null;
      chatAnchor.value = null;
      return;
    }
    const needed = all.length - idx + 5;
    if (idx >= 0 && from > 0 && needed > drawn) { setShown(needed); return; }
    const el = tailCard ?? [...(ref.current?.querySelectorAll<HTMLElement>('[data-item-id]') ?? [])].find((x) => x.dataset.itemId === a.itemId || (x.dataset.itemIds ?? '').split(' ').includes(a.itemId));
    if (!el) { chatAnchor.value = null; return; }
    const host = tailCard ?? (el.firstElementChild as HTMLElement | null) ?? el;
    // A call: its own row, inside its run's row when it is in one (drawn once that row opens).
    const call = (): HTMLElement | null => (Array.from(el.querySelectorAll('[data-tool-id]')) as HTMLElement[]).find((x) => x.dataset.toolId === a.itemId) ?? null;
    const inner = call();
    (inner ?? host).scrollIntoView({ block: 'center' });
    if (!inner && all[idx]?.kind === 'group') requestAnimationFrame(() => call()?.scrollIntoView({ block: 'center' }));
    // Only a command's row unfolds by itself; an edit's or a subagent's card is just reached.
    if (inner && !inner.classList.contains('tool-row-wrap') && revealTool.peek()?.id === a.itemId) revealTool.value = null;
    // A proposal's card: the focus goes to it and it lights up for a moment.
    if (host.dataset.proposalId) {
      atBottom.current = false;
      host.focus({ preventScroll: true });
      // A second press starts the light again: the first one's timer does not cut it short.
      clearTimeout(flashTimers.get(host));
      host.classList.remove('proposal-flash');
      void host.offsetWidth;
      host.classList.add('proposal-flash');
      flashTimers.set(host, setTimeout(() => { host.classList.remove('proposal-flash'); flashTimers.delete(host); }, 2000));
    }
    chatAnchor.value = null;
  }, [items, chatAnchor.value, shown, loading]);
  const visible = all.slice(from);
  const how = { cwd, hides: find && hidesData(sessionId) };
  // A row older than the page shown: show as many as it takes to reach it (and a few before it).
  const reach = (row: number) => {
    const needed = all.length - row + 5;
    if (needed > drawn) setShown(needed);
  };
  const leaveBottom = () => { atBottom.current = false; };
  const more = () => {
    const el = ref.current;
    const from = el ? el.scrollHeight - el.scrollTop : 0;
    setShown(drawn + PAGE);
    // Keep the reading position where it was.
    requestAnimationFrame(() => { if (el) el.scrollTop = el.scrollHeight - from; });
  };
  const chat = (
    <div class="chat" ref={ref} onScroll={(e) => {
      const el = e.currentTarget as HTMLDivElement;
      const near = el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_PX;
      const moved = el.scrollTop !== lastTop.current;
      const resized = el.clientHeight !== lastSize.current.h || el.scrollHeight !== lastSize.current.sh;
      // A scroll event can arrive after a banner or the keyboard changed the layout, and the
      // browser's anchor can move the position: only moving up, or moving without a resize, is leaving.
      if (near) atBottom.current = true;
      else if (el.scrollTop < lastTop.current || (moved && !resized)) atBottom.current = false;
      lastTop.current = el.scrollTop;
      lastSize.current = { h: el.clientHeight, sh: el.scrollHeight };
    }} aria-live="polite">
      <div class="chat-col">
        {all.length > visible.length && <Button size="sm" class="older" type="button" onClick={more}>{tr('session.older', { n: all.length - visible.length })}</Button>}
        {visible.map((r) => {
          const id = r.kind === 'group' ? r.id : r.item.id;
          return (
            <div key={id} data-item-id={id} data-item-ids={r.kind === 'group' ? r.members.map((t) => t.id).join(' ') : undefined} class="chat-anchor" style="display: contents">
              {r.kind === 'group'
                ? <ToolGroup tools={r.tools} members={r.members} cwd={cwd} sessionId={sessionId} byParent={byParent} tasks={links.byTool} plain={plain} />
                : <Item item={r.item} all={items} cwd={cwd} projectPath={projectPath} sessionId={sessionId} asks={asks} model={model} provider={provider} turn={r.turn} onAnswered={onAnswered} renderProposal={renderProposal} asksElsewhere={asksElsewhere} children={r.item.kind === 'tool' ? byParent.get(r.item.id) : undefined} task={r.item.kind === 'tool' ? links.byTool.get(r.item.id) : undefined} />}
            </div>
          );
        })}
        {tail}
      </div>
    </div>
  );
  if (!find) return chat;
  return (
    <div class="chat-frame">
      <ChatFind sessionId={sessionId} rows={all} how={how} scroller={ref} reach={reach} hits={hits} leaveBottom={leaveBottom} />
      <div class="chat-frame-body">
        {chat}
        <ChatMap rows={all} how={how} scroller={ref} reach={reach} hits={hits} leaveBottom={leaveBottom} />
      </div>
    </div>
  );
}
