import type { VNode } from 'preact';

/**
 * The little Markdown a page's text may use: **bold**, *italic*, [a link](https://…), paragraphs
 * split by a blank line and lists of «- ». Turned into elements, never into HTML: whatever else the
 * text holds is shown as text. Only https links, opened apart from the page.
 */

const INLINE = /\*\*([^*]+)\*\*|\*([^*\n]+)\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

function inline(text: string): (string | VNode)[] {
  const out: (string | VNode)[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index! > last) out.push(text.slice(last, m.index));
    if (m[1] !== undefined) out.push(<strong>{m[1]}</strong>);
    else if (m[2] !== undefined) out.push(<em>{m[2]}</em>);
    else if (/^https:\/\/[^\s"'<>]+$/.test(m[4]!)) out.push(<a href={m[4]} target="_blank" rel="noopener noreferrer">{m[3]}</a>);
    else out.push(m[0]);
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ text }: { text: string }): VNode {
  const blocks = text.split(/\n\s*\n/).map((b) => b.split('\n').filter((l) => l.trim()));
  return (
    <div class="ds-prose pg-prose">
      {blocks.filter((lines) => lines.length).map((lines, i) => (
        lines.every((l) => /^\s*[-•]\s+/.test(l))
          ? <ul key={i}>{lines.map((l, k) => <li key={k}>{inline(l.replace(/^\s*[-•]\s+/, ''))}</li>)}</ul>
          : <p key={i}>{inline(lines.join(' '))}</p>
      ))}
    </div>
  );
}
