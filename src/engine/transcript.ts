import type { EngineEvent } from '../shared/events.ts';
import { normalize, commandText, isCompactOutput, textOf, type NormalizeState } from './normalize.ts';
import { claudeToolCall } from './claude-tools.ts';

type Line = Record<string, any>;

const parse = (lines: string[]): Line[] => {
  const out: Line[] = [];
  for (const l of lines) {
    try {
      const v = JSON.parse(l);
      if (v && typeof v === 'object') out.push(v);
    } catch { /* a cut or broken line */ }
  }
  return out;
};

/**
 * The active conversation: from the last message back through parentUuid (or logicalParentUuid,
 * which links across a compaction), walking through every entry with a uuid — attachments and
 * system lines too — and only then keeping what the chat shows. A resumed or
 * forked session keeps other branches in the same file; only the one being continued is shown.
 */
const shown = (e: Line) => (e.type === 'user' || e.type === 'assistant' || (e.type === 'system' && e.subtype === 'compact_boundary')) && !e.isSidechain;

export function activeChain(entries: Line[], keep: (e: Line) => boolean = shown): Line[] {
  const withId = entries.filter((e) => typeof e.uuid === 'string' && !e.isSidechain);
  const last = [...withId].reverse().find(keep);
  if (!last) return [];
  const byId = new Map(withId.map((e) => [e.uuid as string, e]));
  const chain: Line[] = [];
  const seen = new Set<string>();
  let cur: Line | undefined = last;
  while (cur && !seen.has(cur.uuid)) {
    seen.add(cur.uuid);
    chain.push(cur);
    const parent: unknown = cur.parentUuid ?? cur.logicalParentUuid;
    cur = typeof parent === 'string' ? byId.get(parent) : undefined;
  }
  // A chain cut by the window we read (older lines not loaded) still shows what we have, in order.
  return chain.reverse().filter(keep);
}

/**
 * After a summary Claude Code writes its text, then the «/compact» line and its «Compacted» (spec 6):
 * none of them is for the chat, whoever asked for it; the compact notice says it. True for a line to
 * leave out; each line goes through it in order (meta lines are left out before).
 */
function compactLines(): (e: Line) => boolean {
  let summary = false;
  let command = false;
  return (e) => {
    if (e.type === 'system') { summary = true; command = false; return false; }
    if (e.isCompactSummary) { summary = true; return true; }
    if (e.type !== 'user') { summary = false; command = false; return false; }
    const text = textOf(e.message?.content).trim();
    // The «Compacted» comes even when no /compact line was written (Battuta's own summary): still one
    // notice. With no summary in the window it is the normalizer that says the notice by itself, so
    // the raw tags never reach the chat.
    if (isCompactOutput(text)) {
      const afterSummary = summary || command;
      summary = false;
      command = false;
      return afterSummary;
    }
    if (summary && /^\/compact(\s|$)/.test(commandText(text))) { command = true; return true; }
    if (text) { summary = false; command = false; }
    return false;
  };
}

/** The compact notice of a boundary line, with its size and whether the assistant did it by itself. */
const compactOf = (e: Line): EngineEvent => {
  const pre = e.compactMetadata?.preTokens;
  const auto = e.compactMetadata?.trigger === 'auto';
  return { type: 'compact', ...(typeof pre === 'number' ? { preTokens: pre } : {}), ...(auto ? { auto: true as const } : {}) };
};

/** Transcript lines → Battuta's events, through the same normalizer as the live stream (spec 3). */
export function transcriptToEvents(lines: string[]): EngineEvent[] {
  const state: NormalizeState = { lastModelUsage: null, providerCost: null };
  const out: EngineEvent[] = [];
  const hidden = compactLines();
  for (const e of activeChain(parse(lines))) {
    if (e.isMeta || hidden(e)) continue;
    if (e.type === 'system') {
      out.push(compactOf(e));
      continue;
    }
    out.push(...normalize({ ...e, parent_tool_use_id: null, isReplay: false }, state));
  }
  return out;
}

/**
 * Lines just appended to a transcript → events, in the order they were written. No
 * chain walk: a slice of the file has no root to walk to, and what another process appends (even
 * on a branch it went back to) is shown as it comes. `sinceMs` keeps only lines written from then.
 */
export function appendedToEvents(lines: string[], sinceMs?: number): EngineEvent[] {
  const state: NormalizeState = { lastModelUsage: null, providerCost: null };
  const out: EngineEvent[] = [];
  const hidden = compactLines();
  for (const e of parse(lines)) {
    if (!shown(e) || e.isMeta) continue;
    if (sinceMs !== undefined && !(Date.parse(String(e.timestamp ?? '')) >= sinceMs)) continue;
    if (hidden(e)) continue;
    if (e.type === 'system') {
      out.push(compactOf(e));
      continue;
    }
    out.push(...normalize({ ...e, parent_tool_use_id: null, isReplay: false }, state));
  }
  return out;
}

/** The session's name as Claude Code keeps it: the user's (custom-title) over the automatic one. */
export function transcriptTitle(lines: string[]): string | null {
  let custom: string | null = null;
  let ai: string | null = null;
  for (const e of parse(lines)) {
    if (e.type === 'custom-title' && typeof e.customTitle === 'string') custom = e.customTitle;
    if (e.type === 'ai-title' && typeof e.aiTitle === 'string') ai = e.aiTitle;
  }
  return custom ?? ai;
}

/** An engine event with the time the transcript gives it (ms). */
export interface TimedEvent { at: number; e: EngineEvent }

/**
 * The tool calls of a transcript and their results, each with its time (the turns
 * before Battuta started watching): enough to know when each command ran. Every branch and
 * subagent line counts; a call without a result is left out. Results are not cut to
 * TOOL_RESULT_MAX here: these events never reach a tab, and their one reader
 * (generated.ts) keeps only the first TEXT_MAX characters of each.
 */
export function transcriptToolTimes(lines: string[]): TimedEvent[] {
  const out: TimedEvent[] = [];
  for (const l of parse(lines)) {
    const at = Date.parse(String(l.timestamp ?? ''));
    const content = l.message?.content;
    if (!Number.isFinite(at) || !Array.isArray(content)) continue;
    for (const b of content) {
      if (!b || typeof b !== 'object') continue;
      if (l.type === 'assistant' && b.type === 'tool_use' && typeof b.id === 'string' && typeof b.name === 'string') {
        out.push({ at, e: { type: 'assistant', messageId: String(l.message?.id ?? l.uuid ?? ''), parentToolUseId: null, blocks: [{ kind: 'tool_use', id: b.id, name: b.name, input: b.input ?? {}, toolCall: claudeToolCall(b.name, b.input ?? {}) }] } });
      } else if (l.type === 'user' && b.type === 'tool_result' && typeof b.tool_use_id === 'string') {
        const text = typeof b.content === 'string' ? b.content : Array.isArray(b.content) ? b.content.map((c: Line) => (c?.type === 'text' ? String(c.text ?? '') : '')).join('\n') : '';
        out.push({ at, e: { type: 'tool-result', toolUseId: b.tool_use_id, text, isError: b.is_error === true } });
      }
    }
  }
  return out.sort((a, b) => a.at - b.at);
}
