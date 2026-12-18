import type { IndexedMessage, IndexedUsage } from './search-index.ts';

/** The index marks matches with U+0002/U+0003: the same characters in a message are dropped. */
const clean = (s: string) => s.replace(/[\u0002\u0003]/g, '');
const textOf = (content: unknown): string => {
  if (typeof content === 'string') return clean(content);
  if (!Array.isArray(content)) return '';
  return content.filter((b): b is { type: 'text'; text: string } => !!b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string').map((b) => clean(b.text)).join('\n');
};

/** What a transcript's lines add to the index: the user's and Claude's words, and tokens per message. */
export function extract(lines: string[], sidechain = false): { msgs: IndexedMessage[]; usage: IndexedUsage[] } {
  const msgs: IndexedMessage[] = [];
  const usage: IndexedUsage[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    let e: Record<string, unknown>;
    try { e = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    const at = typeof e.timestamp === 'string' ? Date.parse(e.timestamp) || 0 : 0;
    const m = e.message as { role?: string; content?: unknown; id?: string; model?: string; usage?: Record<string, number> } | undefined;
    // A subagent's own file is all sidechain: there it counts; in the session's file it does not.
    if (!m || e.isMeta === true || (e.isSidechain === true && !sidechain)) continue;
    if (e.type === 'user' && m.role === 'user') {
      const body = textOf(m.content).trim();
      // Command wrappers and interruption notes are not something anyone searches for.
      if (body && !body.startsWith('<command-') && !body.startsWith('<local-command') && !body.startsWith('[Request interrupted')) msgs.push({ body: body.slice(0, 20_000), role: 'user', at });
    } else if (e.type === 'assistant') {
      const body = textOf(m.content).trim();
      if (body) msgs.push({ body: body.slice(0, 20_000), role: 'assistant', at });
      // Only a model that is a name: anything else would not go into the index.
      if (m.usage && typeof m.id === 'string' && typeof m.model === 'string' && m.model && m.model !== '<synthetic>') {
        const n = (k: string) => (typeof m.usage![k] === 'number' ? m.usage![k]! : 0);
        usage.push({ messageId: m.id, at, model: m.model, input: n('input_tokens'), output: n('output_tokens'), cacheRead: n('cache_read_input_tokens'), cacheCreation: n('cache_creation_input_tokens') });
      }
    }
  }
  return { msgs, usage };
}
