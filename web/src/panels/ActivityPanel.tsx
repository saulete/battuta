import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { go, t } from '../store.ts';
import { anchorToChat } from '../store.ts';
import { api, ApiError } from '../api.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { Button, Select } from '../design/primitives.tsx';
import { money } from '../format.ts';
import { layoutLane, PAINTED_AGENTS, type LaneChip } from './activity-layout.ts';
import { foldHooks } from './activity-hooks.ts';
import { pickCards, withoutHidden } from './activity-cards.ts';
import { placeTip } from './activity-tip.ts';
import { every, liveClock, liveRefresher, liveTiming, nextActivity } from '../activity-live.ts';
import { onSessionPulse } from '../session-pulse.ts';
import type { ActivityActor, ActivityEvent, ActivityEventKind, ActivityHighlight, ActivitySignal, ActivityView } from '../../../src/shared/activity.ts';
import '../../styles/activity.css';

/**
 * Actividad: the lanes view of one session and its subagents, read from the transcript by
 * the server. Skills, agents, hooks and human messages in time; filters, actor, zoom, signals and
 * «Ver en el chat». Graphs and sequences are later phases: their buttons say so.
 *
 * While the session works the view draws itself: each event of the live stream for this session
 * (session-pulse.ts) asks the server what changed since the revision on screen, grouped by
 * liveRefresher, and the answer is merged. The lanes follow «now» until the person zooms, scrolls
 * back or opens a window; then their view stays put and «Ir a ahora» brings them back.
 */

const ALL: ActivityEventKind[] = ['message', 'skill', 'hook', 'agent', 'milestone', 'compact', 'error', 'team'];
const COLOR: Record<string, string> = { message: 'msg', skill: 'skill', hook: 'hook', agent: 'agent', milestone: 'msg', compact: 'msg', error: 'error', team: 'skill' };
const TYPES = ['skill', 'hook', 'agent', 'message', 'error', 'team'] as const;
const ZOOM_MAX = 8;
const EMPTY_RANGE = { from: 0, to: 0 };
const NO_EVENTS: ActivityEvent[] = [];

const total = (t: { input: number; output: number; cacheRead: number; cacheCreation: number }) => t.input + t.output + t.cacheRead + t.cacheCreation;
const fmtDuration = (ms: number): string => {
  if (!Number.isFinite(ms) || ms <= 0) return '0 s';
  if (ms < 1000) return `${Math.max(1, Math.round(ms))} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0).replace('.', ',')} s`;
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')} min`;
};
const fmtTokens = (n: number): string => n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace('.', ',')} M` : n >= 1000 ? `${Math.round(n / 1000)} k` : String(n);
const fmtTime = (ms: number): string => new Intl.DateTimeFormat(document.documentElement.lang === 'en' ? 'en' : 'es', { hour: '2-digit', minute: '2-digit' }).format(ms);
const fmtRange = (from: number, to: number): string => `${new Intl.DateTimeFormat(document.documentElement.lang === 'en' ? 'en' : 'es', { day: 'numeric', month: 'short' }).format(from)} · ${fmtTime(from)} – ${fmtTime(to)}`;

/** A stable colour for an agent lane: one of the token accents, never a new palette. */
const agentTint = (i: number): string => ['var(--act-skill)', 'var(--act-agent)', 'var(--act-hook)', 'var(--s-ink2)'][i % 4]!;

function ticks(from: number, to: number): number[] {
  const span = to - from;
  if (span <= 0) return [from];
  const base = span <= 2 * 60_000 ? 15_000 : span <= 15 * 60_000 ? 60_000 : span <= 2 * 3600_000 ? 15 * 60_000 : span <= 12 * 3600_000 ? 3600_000 : 6 * 3600_000;
  const step = Math.max(base, Math.ceil(span / 10 / 60_000) * 60_000);
  const out: number[] = [];
  for (let t = Math.ceil(from / step) * step; t <= to && out.length < 12; t += step) out.push(t);
  return out;
}

/** A short name for a chip when it is listed inside a cluster's hover text. */
const shortLabel = (e: ActivityEvent): string => {
  if (e.kind === 'skill') return e.name;
  if (e.kind === 'agent') return e.description;
  if (e.kind === 'milestone') return `PR #${e.prNumber ?? ''}`;
  if (e.kind === 'error') return e.message.slice(0, 40);
  if (e.kind === 'hook') return `${e.hookEvent} ${e.hookName}`;
  if (e.kind === 'message') return e.text.slice(0, 40);
  return e.kind;
};

export function ActivityPanel({ id, costUsd = null, name = null, onAmplified = null }: {
  id: string;
  costUsd?: number | null;
  name?: string | null;
  onAmplified?: ((v: boolean) => void) | null;
}) {
  const tr = t.value;
  const trKey = (k: string, vars?: Record<string, string | number>) => tr(k as Parameters<typeof tr>[0], vars);
  const [view, setView] = useState<ActivityView | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [types, setTypes] = useState<Set<ActivityEventKind>>(new Set(ALL));
  const [actor, setActor] = useState('all');
  /** A set of actors from a card (the aggregated orphan signal); null means the selector decides. */
  const [actorGroup, setActorGroup] = useState<string[] | null>(null);
  /** Battuta's own Stop callback is data, but it is hidden until asked for. */
  const [showBattuta, setShowBattuta] = useState(false);
  /** The card row shows four; «+N» unfolds the rest. */
  const [cardsOpen, setCardsOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [focus, setFocus] = useState<{ from: number; to: number } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  /** Where the pinned card sits inside the panel; null until it has been measured. */
  const [tipPos, setTipPos] = useState<{ left: number; top: number } | null>(null);
  /** Expanded: only the lanes and a slim bar, so a dense session gets the whole window. */
  const [amplified, setAmplified] = useState(false);
  const [scrollW, setScrollW] = useState(900);
  const panel = useRef<HTMLDivElement>(null);
  const timeline = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  /** The chip (or card) that opened the pinned card: the focus goes back to it when it closes. */
  const anchorRef = useRef<HTMLElement | null>(null);
  const amplifyRef = useRef<HTMLButtonElement>(null);
  const exitRef = useRef<HTMLButtonElement>(null);
  const wasAmplified = useRef(false);
  /** Following «now»: the lanes take the live range and keep to its right edge. */
  const [follow, setFollow] = useState(true);
  /** The range on screen when the person moved: new events do not shift it. */
  const [held, setHeld] = useState<{ from: number; to: number } | null>(null);
  /** What the polite live region says; changed at most every `liveTiming.announceMs`. */
  const [news, setNews] = useState('');
  const viewRef = useRef<ActivityView | null>(null);
  const refresher = useRef<ReturnType<typeof liveRefresher> | null>(null);

  // One way in for every read (the first, «Actualizar», a pulse, the heartbeat): the refresher keeps
  // them grouped and one at a time, so an answer never lands on a view it was not made for.
  useEffect(() => {
    let alive = true;
    const sync = async () => {
      const prev = viewRef.current;
      try {
        let next = prev ? nextActivity(prev, await api.activityChanges(id, prev.revision)) : null;
        if (!next) next = await api.activity(id);
        if (!alive) return;
        if (next !== prev) { viewRef.current = next; setView(next); }
        setError(null);
      } catch (e) {
        if (alive) setError(e instanceof ApiError ? e.message : tr('activity.errors.load'));
      } finally {
        if (alive) setLoading(false);
      }
    };
    const r = liveRefresher(sync, { gapMs: () => viewRef.current?.refresh.afterMs || 1000, clock: liveClock });
    refresher.current = r;
    r.poke(true);
    // A hidden page asks nothing; coming back, it catches up at once.
    const poke = () => { if (!document.hidden) r.poke(); };
    const off = onSessionPulse(id, poke);
    document.addEventListener('visibilitychange', poke);
    return () => { alive = false; r.stop(); off(); document.removeEventListener('visibilitychange', poke); };
  }, [id]);
  const load = () => { setLoading(true); refresher.current?.poke(true); };
  const working = !!view && view.refresh.mode !== 'manual';
  const wasWorking = useRef(false);
  // A subagent or a hook writes without a chat event: while it works, ask now and then anyway. Once
  // it stops, one or two last asks catch what Stop hooks and background subagents write after it.
  useEffect(() => {
    const ask = () => { if (!document.hidden) refresher.current?.poke(); };
    if (working) {
      wasWorking.current = true;
      return every(liveClock, liveTiming.heartbeatMs, ask);
    }
    if (!wasWorking.current) return;
    wasWorking.current = false;
    // Already spaced by their own clock: they skip the gap, never an ask that is out.
    const tails = liveTiming.tailMs.map((ms) => liveClock.set(() => { if (!document.hidden) refresher.current?.poke(true); }, ms));
    return () => { for (const t of tails) liveClock.clear(t); };
  }, [working]);
  // New events reach a screen reader as one short sentence, never one per event; what waits is
  // said when its time comes, even if nothing else arrives.
  const seen = useRef<{ count: number | null; pending: number; at: number; timer: unknown }>({ count: null, pending: 0, at: 0, timer: null });
  useEffect(() => {
    if (!view) return;
    const s = seen.current;
    if (s.count !== null && view.events.length > s.count) s.pending += view.events.length - s.count;
    s.count = view.events.length;
    const say = () => {
      s.timer = null;
      if (!s.pending) return;
      setNews(s.pending === 1 ? t.value('activity.live.newOne') : t.value('activity.live.newMany', { n: s.pending }));
      s.pending = 0; s.at = liveClock.now();
    };
    if (!s.pending || s.timer !== null) return;
    const wait = s.at + liveTiming.announceMs - liveClock.now();
    if (wait <= 0) say(); else s.timer = liveClock.set(say, wait);
  }, [view]);
  useEffect(() => () => { if (seen.current.timer !== null) liveClock.clear(seen.current.timer); }, []);

  const events = view?.events ?? NO_EVENTS;
  const [answeredBy, setAnsweredBy] = useState('all');
  const answerers = useMemo(() => [...new Set(events.filter((e) => e.kind === 'team').map((e) => e.by.name))].sort(), [events]);
  const byId = useMemo(() => new Map(events.map((e) => [e.id, e])), [events]);
  const hiddenHookIds = useMemo(() => new Set(events.filter((e) => e.kind === 'hook' && e.owner === 'battuta').map((e) => e.id)), [events]);
  const range = focus ?? (follow ? view?.range : held ?? view?.range) ?? EMPTY_RANGE;
  /** The person moved (zoom, a window, scrolling back): from now on the view is theirs. */
  const leaveNow = () => {
    if (!follow) return;
    setFollow(false);
    setHeld(view?.range ?? null);
  };
  const goNow = () => { setFocus(null); setHeld(null); setFollow(true); };
  // Following with the lanes zoomed: keep to the right edge as they grow.
  useLayoutEffect(() => {
    const el = timeline.current;
    if (follow && el && el.scrollWidth > el.clientWidth) el.scrollLeft = el.scrollWidth;
  }, [follow, view, zoom, scrollW]);
  // «Subagentes» is an actor filter as much as a type: it shows the lanes of the subagents (their
  // skills, hooks and errors), not just the Agent calls. The count is the header's actor count.
  const agentActor = useMemo(() => new Set((view?.actors ?? []).filter((a) => a.kind === 'agent').map((a) => a.id)), [view]);
  const visible = useMemo(() => events.filter((e) => {
    if (e.at < range.from || e.at > range.to) return false;
    if (actor !== 'all' && e.actorId !== actor) return false;
    if (actorGroup && !actorGroup.includes(e.actorId)) return false;
    if (answeredBy !== 'all' && (e.kind !== 'team' || e.by.name !== answeredBy)) return false;
    if (e.kind === 'hook' && !showBattuta && e.owner === 'battuta') return false;
    if (e.kind === 'tool' || types.has(e.kind)) return true;
    return types.has('agent') && agentActor.has(e.actorId);
  }), [events, range, types, actor, actorGroup, agentActor, showBattuta, answeredBy]);
  // Quiet hooks fold by (event, name); Battuta's own are already out when the switch is off.
  const folded = useMemo(() => foldHooks(visible, { showBattuta }), [visible, showBattuta]);
  const actors = useMemo(
    () => (view?.actors ?? []).filter((a) => (actor === 'all' || a.id === actor) && (!actorGroup || actorGroup.includes(a.id))),
    [view, actor, actorGroup],
  );
  // A stable tint per subagent, shared by its dot, its span and its track.
  const agentIndex = useMemo(() => {
    const map = new Map<string, number>();
    for (const a of (view?.actors ?? []).filter((x) => x.kind === 'agent')) map.set(a.id, map.size);
    return map;
  }, [view]);
  // The zoom scales the track, so the collision maths works on real lane pixels.
  const laneWidth = Math.max(160, scrollW * zoom);
  // Memoized: a hover only changes the tip, not the layout of every lane.
  const laid = useMemo(
    () => actors
      .map((a) => ({ a, layout: layoutLane(folded, a, range, { widthPx: laneWidth }) }))
      .filter((x) => !x.layout.empty),
    [actors, folded, range, laneWidth],
  );
  useLayoutEffect(() => {
    const el = timeline.current;
    if (!el) return;
    const measure = () => {
      // The heads column is fixed (208 px, 150 under 1100); the rest is the track's real width.
      const heads = el.querySelector<HTMLElement>('.act-heads');
      setScrollW(Math.max(160, el.clientWidth - (heads?.offsetWidth || 208)));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [view, laid.length > 0]);

  const cardParams = (p: Record<string, string | number>) => Object.fromEntries(Object.entries(p).map(([k, v]) => [k, k === 'duration' || k === 'total' ? fmtDuration(Number(v)) : k === 'tokens' ? fmtTokens(Number(v)) : v]));
  // A card about a hidden Battuta hook would filter to an empty lane: leave it out until shown.
  const cardSet = useMemo(
    () => (showBattuta
      ? { signals: view?.signals ?? [], highlights: view?.highlights ?? [] }
      : withoutHidden(view?.signals ?? [], view?.highlights ?? [], hiddenHookIds)),
    [view, showBattuta, hiddenHookIds],
  );
  const picked = useMemo(
    () => (view ? pickCards(cardSet.signals, cardSet.highlights, cardsOpen) : { cards: [], more: 0 }),
    [view, cardSet, cardsOpen],
  );
  const cards = picked.cards;
  const selectedEvent = selected ? byId.get(selected) ?? null : null;
  const closeTip = (focusAnchor = false) => {
    setSelected(null);
    setTipPos(null);
    const anchor = anchorRef.current;
    anchorRef.current = null;
    if (focusAnchor) anchor?.focus();
  };
  const openTip = (e: ActivityEvent, el: HTMLElement | null) => {
    if (selected === e.id) { closeTip(true); return; }
    anchorRef.current = el;
    setSelected(e.id);
  };
  // Place the card after it is painted: next to the chip, flipped and kept inside the panel.
  useLayoutEffect(() => {
    if (!selectedEvent) { setTipPos(null); return; }
    const p = panel.current, c = tipRef.current;
    if (!p || !c) return;
    const pr = p.getBoundingClientRect();
    const ar = anchorRef.current?.getBoundingClientRect();
    const card = { width: c.offsetWidth || 286, height: c.offsetHeight || 180 };
    const anchor = ar
      ? { left: ar.left - pr.left, top: ar.top - pr.top, width: ar.width, height: ar.height }
      : { left: pr.width / 2, top: pr.height / 2, width: 0, height: 0 };
    setTipPos(placeTip({ panel: { width: p.clientWidth, height: p.clientHeight }, anchor, card }));
    c.querySelector<HTMLElement>('.act-x')?.focus();
  }, [selectedEvent]);
  // Entering focuses «Salir»; leaving gives the focus back to «Ampliar».
  useLayoutEffect(() => {
    if (amplified) exitRef.current?.focus();
  }, [amplified]);
  useEffect(() => {
    if (wasAmplified.current && !amplified) amplifyRef.current?.focus();
    wasAmplified.current = amplified;
  }, [amplified]);
  // Leaving the tab (or the session) restores the page chrome.
  useEffect(() => () => onAmplified?.(false), []);
  useEffect(() => {
    if (!selectedEvent) return;
    const onDown = (ev: Event) => {
      const target = ev.target as Element | null;
      // A click inside the card is a link; a click on a chip opens its own card.
      if (!target || target.closest('.act-tip') || target.closest('.act-lanes')) return;
      closeTip(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [selectedEvent]);
  // Escape closes the card first; only then does it leave the amplified view.
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape') return;
      if (selectedEvent) { ev.preventDefault(); closeTip(true); return; }
      if (amplified) { ev.preventDefault(); setAmplified(false); onAmplified?.(false); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedEvent, amplified]);

  if (loading && !view) return <div class="act-panel"><div class="act-empty" aria-busy="true">{tr('activity.loading')}</div></div>;
  if (error && !view) return <div class="act-panel"><div class="act-empty"><p>{error}</p><Button onClick={load}>{tr('activity.retry')}</Button></div></div>;
  if (!view) return null;
  if (!view.events.length) {
    const why = view.coverage.reason === 'no-transcript' ? tr('activity.empty.noTranscript') : tr('activity.empty.none');
    return <div class="act-panel"><div class="act-empty"><p>{why}</p><Button onClick={load}>{tr('activity.refresh')}</Button></div></div>;
  }

  const setType = (k: ActivityEventKind | 'all') => {
    if (k === 'all') { setTypes(new Set(ALL)); return; }
    if (types.size === 1 && types.has(k)) { setTypes(new Set(ALL)); return; }
    setTypes(new Set([k]));
  };
  const clearFilters = () => { setTypes(new Set(ALL)); setActor('all'); setActorGroup(null); setAnsweredBy('all'); setFocus(null); };
  const focusOn = (r: { from: number; to: number }) => { leaveNow(); setFocus(r); };
  const focusTimes = (lo: number, hi: number, pad = 30_000) => {
    const from = Math.max(view.range.from, lo - pad);
    const to = Math.min(view.range.to, Math.max(hi + pad, from + 60_000));
    focusOn({ from, to });
  };
  const applyCard = (c: ActivitySignal | ActivityHighlight, el: HTMLElement | null) => {
    const action = 'action' in c ? c.action : undefined;
    if (action) {
      if (action.types) setTypes(new Set(action.types));
      if (action.actorIds) { setActorGroup(action.actorIds); setActor('all'); }
      if (action.actorId) { setActor(action.actorId); setActorGroup(null); }
      if (action.from !== undefined && action.to !== undefined) focusOn({ from: action.from, to: action.to });
    } else if (c.eventIds[0]) {
      const e = byId.get(c.eventIds[0]);
      if (e) { openTip(e, el); focusOn({ from: Math.max(view.range.from, e.at - 5 * 60_000), to: Math.min(view.range.to, e.at + 5 * 60_000) }); }
    }
  };
  const openCluster = (c: LaneChip) => {
    closeTip(false);
    const times = c.events.map((e) => e.at);
    const lo = Math.min(...times);
    const hi = Math.max(...times);
    focusTimes(lo, hi, Math.max(30_000, (hi - lo) / 4));
    setZoom((z) => Math.max(z, 2));
  };
  const zoomBy = (dir: 1 | -1) => {
    const step = zoom < 2 ? 0.25 : zoom < 4 ? 0.5 : 1;
    const next = Math.min(ZOOM_MAX, Math.max(1, zoom + dir * step));
    if (next === zoom) return;
    leaveNow();
    setZoom(next);
  };
  /** Scrolling the lanes back, away from the right edge, is moving too. */
  const onScroll = (ev: Event) => {
    const el = ev.currentTarget as HTMLElement;
    if (follow && el.scrollWidth > el.clientWidth && el.scrollLeft + el.clientWidth < el.scrollWidth - 4) leaveNow();
  };
  // «Ir a ahora» only while it works, or when something came after the person moved away: a
  // stopped session keeps today's view, with no button for a window opened from a card.
  const offNow = !follow && (working || (!!held && view.range.to > held.to));
  const fitSelection = () => {
    if (selectedEvent) { focusTimes(selectedEvent.at, selectedEvent.at, 5 * 60_000); setZoom(1); return; }
    if (focus) { setZoom(1); return; }
    if (actorGroup) {
      const list = view.actors.filter((a) => actorGroup.includes(a.id));
      if (list.length) { focusTimes(Math.min(...list.map((a) => a.from)), Math.max(...list.map((a) => a.to ?? view.range.to))); setZoom(1); }
      return;
    }
    if (actor !== 'all') {
      const a = view.actors.find((x) => x.id === actor);
      if (a) { focusTimes(a.from, a.to ?? view.range.to); setZoom(1); }
    }
  };
  const canFitSelection = !!selectedEvent || !!focus || actor !== 'all' || !!actorGroup;
  const anchorOf = (e: ActivityEvent): string | null => {
    if (e.actorId.startsWith('agent:') && e.parentToolUseId) return e.parentToolUseId;
    if (e.kind === 'message' || e.kind === 'skill' || e.kind === 'agent' || e.kind === 'hook') return e.toolUseId ?? (e.kind === 'message' ? e.messageId : null) ?? e.parentToolUseId ?? null;
    return e.parentToolUseId ?? null;
  };

  const lang = document.documentElement.lang === 'en' ? 'en' : 'es';
  // Battuta's own hooks are hidden by default and do not count in the figure until asked.
  const hookCount = view.totals.hooks - (showBattuta ? 0 : view.totals.battutaHooks);
  const counts = { skill: view.totals.skills, hook: hookCount, agent: view.totals.subagents, message: view.totals.messages, error: view.totals.errors, team: view.events.filter((e) => e.kind === 'team').length };
  // «Todo» and the footer count the same paintable events: no hidden hooks, milestones included.
  const countsAll = view.events.length - (showBattuta ? 0 : view.totals.battutaHooks);
  // The note only speaks for the lanes the type filter could paint: a quiet fork has no events,
  // so with «Mensajes» or «Hitos» selected its count is noise.
  const typesShowAgents = types.size === ALL.length || types.has('agent') || types.has('skill') || types.has('hook');
  const quiet = typesShowAgents
    ? view.actors.filter((a) => a.kind === 'agent' && a.empty && (actor === 'all' || a.id === actor) && (!actorGroup || actorGroup.includes(a.id))).length
    : 0;
  const laneOrder = ['you', 'session', 'agent'];
  const nameOf = (a: ActivityActor): string => a.kind === 'you' ? tr('activity.actor.you') : a.kind === 'session' ? tr('activity.actor.session') : a.name;
  const subOf = (a: ActivityActor): string => {
    if (a.kind === 'you') return `${tr('activity.lane.type.you')} · ${tr('activity.actor.messages', { n: a.counts.messages })}`;
    if (a.kind === 'session') return `${tr('activity.lane.type.session')} · ${fmtDuration(a.durationMs ?? 0)}`;
    return `${a.agentType ?? 'agent'} · ${fmtDuration(a.durationMs ?? 0)}`;
  };
  // All subagents are read and counted; only twelve lanes are painted, with «N más» in place.
  const ordered = laneOrder.flatMap((kind) => laid.filter((x) => x.a.kind === kind));
  const agentLanes = ordered.filter((x) => x.a.kind === 'agent');
  const lanes = [...ordered.filter((x) => x.a.kind !== 'agent'), ...agentLanes.slice(0, PAINTED_AGENTS)];
  const moreAgents = agentLanes.length - Math.min(agentLanes.length, PAINTED_AGENTS);
  const hookCountFor = (actorId: string) => visible.filter((e) => e.kind === 'hook' && e.actorId === actorId).length;
  const metaOf = (a: ActivityActor): string => {
    if (a.kind === 'you') return '';
    const parts: string[] = [];
    if (a.kind === 'agent') parts.push(a.counts.tools === 1 ? tr('activity.lane.toolsOne') : tr('activity.lane.tools', { n: a.counts.tools }));
    if (a.counts.skills) parts.push(a.counts.skills === 1 ? tr('activity.lane.skillsOne') : tr('activity.lane.skills', { n: a.counts.skills }));
    const hooks = hookCountFor(a.id);
    if (hooks) parts.push(hooks === 1 ? tr('activity.lane.hooksOne') : tr('activity.lane.hooks', { n: hooks }));
    const tokens = total(a.tokens);
    if (tokens) parts.push(fmtTokens(tokens));
    return parts.join(' · ');
  };
  const spanMetaOf = (a: ActivityActor): string => {
    const parts: string[] = [];
    if (a.counts.tools) parts.push(a.counts.tools === 1 ? tr('activity.lane.toolsOne') : tr('activity.lane.tools', { n: a.counts.tools }));
    const tokens = total(a.tokens);
    if (tokens) parts.push(fmtTokens(tokens));
    parts.push(fmtDuration(a.durationMs ?? 0));
    return parts.join(' · ');
  };
  return (
    <div class={`act-panel${amplified ? ' act-amplified' : ''}`} ref={panel} aria-label={tr('activity.title')}>
      {amplified && (
        <div class="act-ampbar">
          <b>{name ?? tr('activity.title')}</b>
          <span class="act-amp-range">{fmtRange(view.range.from, view.range.to)}</span>
          <span class="act-amp-hint">{tr('activity.escapeHint')}</span>
          <button ref={exitRef} type="button" class="act-tool act-exit" title={tr('activity.exitTitle')} onClick={() => { setAmplified(false); onAmplified?.(false); }}>{tr('activity.exit')}</button>
        </div>
      )}
      <div class="act-head">
        <div class="act-stats">
          <span class="act-stat skill"><DesignIcon name="sparkles" size={14} /><b>{view.totals.skills}</b><span>{tr('activity.stats.skills')}</span></span>
          <span class="act-stat agent"><DesignIcon name="child" size={14} /><b>{view.totals.subagents}</b><span>{tr('activity.stats.agents')}</span></span>
          <span class="act-stat hook"><DesignIcon name="bolt" size={14} /><b>{hookCount}</b><span>{tr('activity.stats.hooks')}</span></span>
          <span class="act-stat msg"><DesignIcon name="user" size={14} /><b>{view.totals.messages}</b><span>{tr('activity.stats.messages')}</span></span>
          <span class="act-stat time"><DesignIcon name="clock" size={14} /><b>{fmtDuration(view.totals.durationMs)}</b><span>{tr('activity.stats.duration')}</span></span>
          <span class="act-stat time" title={tr('activity.stats.tokensTitle', { input: fmtTokens(view.totals.tokens.input), output: fmtTokens(view.totals.tokens.output), cache: fmtTokens(view.totals.tokens.cacheRead + view.totals.tokens.cacheCreation) })}><DesignIcon name="usage" size={14} /><b>{fmtTokens(total(view.totals.tokens))}</b><span>{tr('activity.stats.tokensBase')}</span></span>
          {costUsd !== null && <span class="act-stat time" title={tr('activity.stats.costTitle')}><DesignIcon name="usage" size={14} /><b>{money(lang, costUsd)}</b><span>{tr('activity.stats.cost')}</span></span>}
          {working && follow && <span class="act-live" title={tr('activity.live.title')}><span class="act-live-dot" aria-hidden="true" />{tr('activity.live.on')}<span class="sr-only">{tr('activity.live.title')}</span></span>}
          <span class="act-range">{fmtRange(view.range.from, view.range.to)}</span>
        </div>
        <div class="act-bar">
          <div class="act-fchips" role="group" aria-label={tr('activity.filters.types')}>
            <button type="button" class={`act-fchip${types.size === ALL.length ? ' on' : ''}`} onClick={() => setType('all')}>{tr('activity.filters.all')} <span class="act-n">{countsAll}</span></button>
            {TYPES.map((k) => (
              <button key={k} type="button" data-filter={k} class={`act-fchip${types.has(k) ? ' on' : ''}`} onClick={() => setType(k)}>
                <span class={`act-sw ${COLOR[k]}`} />{tr(`activity.filters.${k}`)} <span class="act-n">{counts[k]}</span>
              </button>
            ))}
          </div>
          <span class="act-grow" />
          <button type="button" class={`act-tool act-icon${showBattuta ? ' on' : ''}`} aria-pressed={showBattuta} aria-label={tr('activity.battutaHooks')} onClick={() => setShowBattuta((v) => !v)} title={tr('activity.battutaHooksTitle')}>
            <DesignIcon name="bolt" size={13} />
          </button>
          <label class="act-selectwrap"><span class="sr-only">{tr('activity.filters.actor')}</span>
            <Select size="sm" class="act-select" value={actor} onChange={(e) => { setActor((e.currentTarget as HTMLSelectElement).value); setActorGroup(null); }}>
              <option value="all">{tr('activity.filters.allActors')}</option>
              {view.actors.map((a) => <option key={a.id} value={a.id}>{a.kind === 'you' ? tr('activity.actor.you') : a.kind === 'session' ? tr('activity.actor.session') : a.name}</option>)}
            </Select>
          </label>
          {answerers.length > 0 && <label class="act-selectwrap"><span class="sr-only">{tr('activity.filters.answeredBy')}</span>
            <Select size="sm" class="act-select" value={answeredBy} onChange={(e) => setAnsweredBy((e.currentTarget as HTMLSelectElement).value)}>
              <option value="all">{tr('activity.filters.allAnswerers')}</option>
              {answerers.map((name) => <option key={name} value={name}>{name}</option>)}
            </Select>
          </label>}
          <div class="act-zoom"><button type="button" title={tr('activity.zoomOut')} onClick={() => zoomBy(-1)}><DesignIcon name="search" size={13} /></button><span>{Math.round(zoom * 100)} %</span><button type="button" title={tr('activity.zoomIn')} onClick={() => zoomBy(1)}><DesignIcon name="plus" size={13} /></button></div>
          <button type="button" class="act-tool act-icon act-fit-all" aria-label={tr('activity.fitAll')} onClick={() => { setZoom(1); goNow(); }} title={tr('activity.fitAll')}><DesignIcon name="expand" size={13} /></button>
          <button type="button" class="act-tool act-icon act-fit-selection" aria-label={tr('activity.fitSelection')} onClick={fitSelection} disabled={!canFitSelection} title={tr('activity.fitSelection')}><DesignIcon name="expand" size={13} /></button>
          <button type="button" class="act-tool act-icon" aria-label={tr('activity.refresh')} onClick={load} title={tr('activity.refresh')}><DesignIcon name="automate" size={13} /></button>
          <button ref={amplifyRef} type="button" class="act-tool act-amplify" aria-expanded={amplified} aria-controls={`act-timeline-${id}`} aria-label={tr('activity.amplifyTitle')} title={tr('activity.amplifyTitle')} onClick={() => { setAmplified(true); onAmplified?.(true); }}>
            <DesignIcon name="expand" size={13} /><span>{tr('activity.amplify')}</span>
          </button>
        </div>
      </div>

      {error && <div class="act-partial" role="status">{error} <button type="button" class="act-link" onClick={load}>{tr('activity.retry')}</button></div>}
      {!view.coverage.complete && view.coverage.missing && <div class="act-partial" role="status">{tr('activity.partial', { where: trKey(`activity.partialWhere.${view.coverage.missing.where}`), size: view.coverage.missing.bytes ? `${Math.round(view.coverage.missing.bytes / 1024 / 1024)} MB` : '' })}</div>}
      {!!view.coverage.subagentsOmitted && <div class="act-partial" role="status">{tr(view.coverage.subagentsOmitted === 1 ? 'activity.partialSubagentsOne' : 'activity.partialSubagentsMany', { n: view.coverage.subagentsOmitted })}</div>}
      {focus && <div class="act-focus"><span>{tr('activity.window', { from: fmtTime(focus.from), to: fmtTime(focus.to) })}</span><button type="button" class="act-link" onClick={() => setFocus(null)}>{tr('activity.clear')}</button></div>}
      {actorGroup && <div class="act-focus"><span>{tr('activity.actorGroup', { n: actorGroup.length })}</span><button type="button" class="act-link" onClick={() => setActorGroup(null)}>{tr('activity.clear')}</button></div>}

      {!!cards.length && (
        <div class={`act-cards${cardsOpen ? '' : ' compact'}`}>
          {cards.map((c) => (
            <button key={c.id} type="button" class={`act-card ${'severity' in c ? c.severity : 'info'} ${c.kind}`} title={`${trKey(c.titleKey, cardParams(c.params))} — ${trKey(c.detailKey, cardParams(c.params))}`} onClick={(ev) => applyCard(c, ev.currentTarget)}>
              <span class="act-card-ic"><DesignIcon name={c.kind.includes('hook') ? 'bolt' : c.kind.includes('skill') ? 'sparkles' : c.kind.includes('agent') ? 'child' : 'alert'} size={14} /></span>
              <span class="act-card-text"><b>{trKey(c.titleKey, cardParams(c.params))}</b><span>{trKey(c.detailKey, cardParams(c.params))}</span></span>
              <span class="act-card-time">{fmtTime(c.at)}</span>
            </button>
          ))}
          {picked.more > 0 && <button type="button" class="act-card act-card-more" onClick={() => setCardsOpen(true)}><span class="act-card-ic"><DesignIcon name="plus" size={14} /></span><span class="act-card-text"><b>{tr('activity.cards.more', { n: picked.more })}</b></span></button>}
        </div>
      )}
      {cardsOpen && <button type="button" class="act-link act-cards-less" onClick={() => setCardsOpen(false)}>{tr('activity.cards.less')}</button>}

      {quiet > 0 && <div class="act-quiet"><DesignIcon name="child" size={12} />{tr('activity.quietSubagents', { n: quiet })}</div>}
      {moreAgents > 0 && <div class="act-quiet"><DesignIcon name="child" size={12} />{tr(moreAgents === 1 ? 'activity.moreSubagentsOne' : 'activity.moreSubagentsMany', { n: moreAgents })}</div>}

      {lanes.length === 0 ? (
        <div class="act-none">
          <p>{tr('activity.noResults')}</p>
          <Button onClick={clearFilters}>{tr('activity.clearFilters')}</Button>
        </div>
      ) : (
        <div class="act-timeline" id={`act-timeline-${id}`} ref={timeline} onScroll={onScroll} tabIndex={-1} aria-label={tr('activity.live.timeline')}>
          <div class="act-heads">
            <div class="act-axis-cell">{tr('activity.filters.actor')}</div>
            {lanes.map(({ a, layout }) => (
              <div key={a.id} class={`act-headrow ${a.kind}`} data-kind={a.kind} style={{ height: `${layout.height}px` }}>
                <div class="act-headtop"><span class={`act-dot ${a.kind}`} style={a.kind === 'agent' ? { background: agentTint(agentIndex.get(a.id) ?? 0) } : undefined} /><span class="act-name">{nameOf(a)}</span></div>
                <span class="act-headsub">{subOf(a)}</span>
                {a.kind !== 'you' && metaOf(a) && <span class="act-headmeta">{metaOf(a)}</span>}
              </div>
            ))}
          </div>
          <div class="act-scroll">
            <div class="act-inner" style={{ width: `${laneWidth}px` }}>
              <div class="act-axis">
                {ticks(range.from, range.to).map((t) => <span key={t} class="act-tick" style={{ left: `${((t - range.from) / Math.max(1, range.to - range.from)) * 100}%` }}>{fmtTime(t)}</span>)}
              </div>
              <div class="act-lanes">
                {ticks(range.from, range.to).map((t) => <span key={`g${t}`} class="act-grid" style={{ left: `${((t - range.from) / Math.max(1, range.to - range.from)) * 100}%` }} />)}
                {view.turns.filter((turn) => turn.end > range.from && turn.start < range.to).map((turn, i) => (
                  <div key={turn.index} class={`act-turnband${i % 2 ? ' alt' : ''}`} style={{ left: `${((Math.max(turn.start, range.from) - range.from) / Math.max(1, range.to - range.from)) * 100}%`, width: `${((Math.min(turn.end, range.to) - Math.max(turn.start, range.from)) / Math.max(1, range.to - range.from)) * 100}%` }}><span>T{turn.index}</span></div>
                ))}
                {lanes.map(({ a, layout }) => {
                  const isAgent = a.kind === 'agent';
                  const tint = isAgent ? agentTint(agentIndex.get(a.id) ?? 0) : undefined;
                  const spanLeft = isAgent ? ((Math.max(a.from, range.from) - range.from) / Math.max(1, range.to - range.from)) * 100 : 0;
                  const spanWidth = isAgent ? ((Math.min(a.to ?? range.to, range.to) - Math.max(a.from, range.from)) / Math.max(1, range.to - range.from)) * 100 : 0;
                  return (
                    <div key={a.id} class={`act-lane ${a.kind}`} style={{ height: `${layout.height}px` }}>
                      <div class="act-track">
                        {isAgent && spanWidth > 0 && <div class="act-span" style={{ left: `${spanLeft}%`, width: `${spanWidth}%`, ...(tint ? { borderColor: tint, background: `color-mix(in srgb, ${tint} 7%, transparent)` } : {}) }}><span class="act-span-label" style={tint ? { color: tint } : undefined}><DesignIcon name="child" size={10} />{a.name}<em>{spanMetaOf(a)}</em></span></div>}
                        {layout.chips.map((c) => <LaneChipView key={c.id} c={c} select={openTip} selected={selected} onCluster={openCluster} />)}
                        {isAgent && a.orphan && <span class="act-orphan">{tr('activity.detail.unlinked')}</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      )}

      {offNow && lanes.length > 0 && <button type="button" class="act-now" onClick={() => { goNow(); timeline.current?.focus(); }}><DesignIcon name="clock" size={12} />{tr('activity.live.goNow')}</button>}
      <div class="sr-only" aria-live="polite">{news}</div>

      {selectedEvent && (
        <div ref={tipRef} class="act-tip act-tip-pinned" style={{ left: `${tipPos?.left ?? 0}px`, top: `${tipPos?.top ?? 0}px`, visibility: tipPos ? 'visible' : 'hidden' }} role="dialog" aria-label={tr('activity.detail.title')}>
          <div class="act-tip-head"><span class={`act-kind ${selectedEvent.kind}`}>{trKey(`activity.kind.${selectedEvent.kind}`)}</span><span class="act-tip-time">{fmtTime(selectedEvent.at)}</span><button type="button" class="act-x" aria-label={tr('activity.detail.close')} onClick={() => closeTip(true)}>×</button></div>
          <EventDetail e={selectedEvent} />
          {anchorOf(selectedEvent) && <div class="act-tip-actions"><button type="button" class="act-link" onClick={() => anchorToChat(id, anchorOf(selectedEvent)!)}>{tr('activity.detail.toChat')} →</button></div>}
        </div>
      )}
    </div>
  );

}

function LaneChipView({ c, select, selected, onCluster }: {
  c: LaneChip;
  select: (e: ActivityEvent, el: HTMLElement) => void;
  selected: string | null;
  onCluster: (c: LaneChip) => void;
}) {
  const tr = t.value;
  if (c.kind === 'cluster') {
    const names = c.events.slice(0, 6).map(shortLabel).join(', ');
    const title = tr('activity.cluster.title', { n: c.events.length, names: c.events.length > 6 ? `${names}…` : names });
    return (
      <button type="button" class={`act-cluster ${c.layer}`} style={{ left: `${c.left}%`, top: `${c.top}px`, maxWidth: `${c.width}%` }} title={title} onClick={() => onCluster(c)}>
        <DesignIcon name="git-branch" size={10} />{c.layer === 'hook' || c.layer === 'error' ? `×${c.events.length}` : tr('activity.cluster.count', { n: c.events.length })}
      </button>
    );
  }
  const e = c.event!;
  const onClick = (ev: Event) => select(e, ev.currentTarget as HTMLElement);
  const onKeyDown = (ev: KeyboardEvent) => { if (ev.key === 'Enter') { ev.preventDefault(); select(e, ev.currentTarget as HTMLElement); } };
  const time = fmtTime(e.at);
  const end = c.end ? ' end' : '';
  const on = selected === e.id ? ' on' : '';
  const style = { left: `${c.left}%`, top: `${c.top}px`, maxWidth: `${c.width}%` };
  if (e.kind === 'hook' && e.hookGroup) {
    const g = e.hookGroup;
    const owner = g.owner ?? e.owner;
    const label = `${e.hookEvent} · ${e.hookName}${g.count > 1 ? ` ×${g.count}` : ''}${g.durationMs ? ` · ${fmtDuration(g.durationMs)}` : ''}`;
    return (
      <button type="button" class={`act-hookgroup${owner ? ` ${owner}` : ''}${end}${on}`} style={style} onClick={onClick} onKeyDown={onKeyDown} title={time}>
        <DesignIcon name="bolt" size={10} /><span>{label}</span>
      </button>
    );
  }
  if (e.kind === 'hook') return (
    <button type="button" class={`act-hook ${e.status ?? 'ok'}${on}`} style={{ left: `${c.left}%`, top: `${c.top}px` }} onClick={onClick} onKeyDown={onKeyDown} title={time} aria-label={`${e.hookEvent} ${e.hookName}`} />
  );
  if (e.kind === 'message') return (
    <button type="button" class={`act-msg${e.origin === 'peer' ? ' peer' : ''}${end}${on}`} style={style} onClick={onClick} onKeyDown={onKeyDown} title={time}>
      {e.origin === 'peer' ? <DesignIcon name="child" size={10} /> : <span class="act-msgdot" />}<span class="act-msgtext">{e.text}</span>
    </button>
  );
  if (e.kind === 'agent') return (
    <button type="button" class={`act-chip agent${end}${on}`} style={style} onClick={onClick} onKeyDown={onKeyDown} title={time}>
      <DesignIcon name="child" size={11} /><span>{e.description}</span>
    </button>
  );
  if (e.kind === 'skill') return (
    <button type="button" class={`act-chip skill${end}${on}`} style={style} onClick={onClick} onKeyDown={onKeyDown} title={time}>
      <DesignIcon name="sparkles" size={11} /><span>{e.name}</span>
    </button>
  );
  if (e.kind === 'error') return (
    <button type="button" class={`act-error ${e.errorKind ?? 'tool'}${on}`} style={{ left: `${c.left}%`, top: `${c.top}px` }} onClick={onClick} onKeyDown={onKeyDown} title={time} aria-label={tr('activity.kind.error')} />
  );
  if (e.kind === 'team') {
    return (
      <button type="button" class={`act-flag team${end}${on}`} style={style} onClick={onClick} onKeyDown={onKeyDown} title={time}><DesignIcon name="check" size={10} />{teamTitle(e)}</button>
    );
  }
  if (e.kind === 'compact') return (
    <button type="button" class={`act-flag${end}${on}`} style={style} onClick={onClick} onKeyDown={onKeyDown} title={time}><DesignIcon name="clock" size={10} />{tr('activity.kind.compact')}</button>
  );
  const repeats = e.kind === 'milestone' && e.count && e.count > 1 ? ` ×${e.count}` : '';
  return (
    <button type="button" class={`act-flag${end}${on}`} style={style} onClick={onClick} onKeyDown={onKeyDown} title={time}><DesignIcon name="git-branch" size={10} />{e.kind === 'milestone' ? `PR #${e.prNumber ?? ''}${repeats}` : e.kind}</button>
  );
}

/** A team row's title: who answered, or what let it through with no card (a session that could run it, the person's trust). */
function teamTitle(e: Extract<ActivityEvent, { kind: 'team' }>): string {
  const tr = t.value;
  if (!('option' in e)) return tr(e.action === 'closed' ? 'activity.team.closedBy' : 'activity.team.archivedBy', { name: e.by.name });
  if (e.option === 'trusted') return e.count && e.count > 1 ? tr('activity.team.approvedTrustedMany', { count: e.count }) : tr('activity.team.approvedTrusted');
  return tr(e.option === 'own' ? 'activity.team.approvedOwn' : 'activity.team.answeredBy', { name: e.by.name });
}

function EventDetail({ e }: { e: ActivityEvent }) {
  const tr = t.value;
  const trKey = (k: string) => tr(k as Parameters<typeof tr>[0]);
  const line = (k: string, v: ComponentChildren) => <div class="act-line"><span>{k}</span><b>{v}</b></div>;
  if (e.kind === 'skill') return <><div class="act-tip-title">{e.name}</div><div class="act-tip-sub">{e.fullName}</div>{e.args && line(tr('activity.detail.what'), e.args)}{e.tokens && line(tr('activity.detail.tokens'), `${fmtTokens(total(e.tokens))} · ${tr('activity.detail.ofMessage')}`)}{line(tr('activity.detail.actor'), e.actorId === 'session' ? tr('activity.actor.session') : e.actorId === 'you' ? tr('activity.actor.you') : e.actorId.replace(/^agent:/, ''))}</>;
  if (e.kind === 'hook') return <><div class="act-tip-title">{e.hookEvent} · {e.hookName}{e.hookGroup && e.hookGroup.count > 1 ? ` ×${e.hookGroup.count}` : ''}</div>{e.owner && line(tr('activity.detail.owner'), tr(`activity.hookOwner.${e.owner}`))}{e.hookGroup && line(tr('activity.detail.count'), e.hookGroup.count)}{line(tr('activity.detail.status'), trKey(`activity.status.${e.status ?? 'ok'}`))}{e.durationMs !== undefined && line(tr('activity.detail.duration'), fmtDuration(e.durationMs))}{e.command && line(tr('activity.detail.command'), <code>{e.command}</code>)}{e.decision && line(tr('activity.detail.decision'), e.decision)}{e.output && <div class="act-output">{e.output}</div>}{line(tr('activity.detail.actor'), e.actorId === 'session' ? tr('activity.actor.session') : e.actorId.replace(/^agent:/, ''))}</>;
  if (e.kind === 'agent') return <><div class="act-tip-title">{e.description}</div><div class="act-tip-sub">{e.agentType}</div>{e.prompt && line(tr('activity.detail.prompt'), e.prompt)}{e.result && line(tr('activity.detail.result'), e.result)}</>;
  if (e.kind === 'message') return <><div class="act-tip-title">{e.text}</div>{line(tr('activity.detail.origin'), trKey(`activity.origin.${e.origin}`))}</>;
  if (e.kind === 'error') return <><div class="act-tip-title">{e.message}</div>{e.errorKind && line(tr('activity.detail.errorKind'), tr(`activity.errorKind.${e.errorKind}`))}{line(tr('activity.detail.origin'), e.source)}</>;
  if (e.kind === 'team' && (e.action === 'permission' || e.action === 'question' || e.action === 'plan')) return <><div class="act-tip-title">{teamTitle(e)}</div>{line(tr('activity.team.kind'), trKey(`activity.team.action.${e.action}`))}{line(tr('activity.team.what'), e.what)}{!!e.count && e.count > 1 && line(tr('activity.team.count'), e.count)}{line(tr('activity.team.option'), trKey(`team.option.${e.option}`))}{e.bypass && line(tr('activity.team.bypass'), tr('activity.team.yes'))}{e.action === 'permission' && e.option === 'always' && <Button variant="link" onClick={() => go('settings', 'permissions')}>{tr('activity.team.revoke')}</Button>}</>;
  if (e.kind === 'team' && (e.action === 'closed' || e.action === 'archived')) {
    const title = e.action === 'closed' ? 'activity.team.closedBy' : 'activity.team.archivedBy';
    return <><div class="act-tip-title">{tr(title, { name: e.by.name })}</div>{line(tr('activity.team.kindEnd'), trKey(`activity.team.action.${e.action}`))}{e.worktree && <>{line(tr('activity.team.worktree'), tr('activity.team.worktreeState.kept'))}{line(tr('activity.team.worktreeWhy'), trKey(`activity.team.worktreeReason.${e.worktree.reason}`))}</>}</>;
  }
  if (e.kind === 'compact') return <><div class="act-tip-title">{tr('activity.kind.compact')}</div>{e.preTokens !== undefined && line(tr('activity.detail.tokens'), fmtTokens(e.preTokens))}</>;
  if (e.kind === 'milestone') return <><div class="act-tip-title">PR #{e.prNumber ?? ''}</div>{!!e.count && e.count > 1 && line(tr('activity.detail.repeats'), e.count)}{e.url && <a href={e.url} target="_blank" rel="noreferrer">{e.url}</a>}</>;
  return <><div class="act-tip-title">{trKey(`activity.kind.${e.kind}`)}</div></>;
}
