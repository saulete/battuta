import { parseFragment } from 'parse5';
import type { Child, El } from '../html-fragment.ts';

/**
 * The plain-text half of a message, made from its cleaned HTML: paragraphs and line breaks as lines,
 * each item of a list with its dash, a quoted original with `> `, and a link as its text, or as the
 * address alone when the text already is the address.
 */
export function htmlToPlainText(html: string): string {
  const fragment = parseFragment(html);
  return normalize(render(fragment.childNodes as Child[], 0));
}

const MAX_DEPTH = 60;

function render(nodes: Child[], depth: number): string {
  if (depth > MAX_DEPTH) return '';
  let out = '';
  for (const node of nodes) {
    if (node.nodeName === '#text') { out += (node as { value: string }).value; continue; }
    if (node.nodeName !== '#element' && !('tagName' in node)) continue;
    const el = node as El;
    const tag = el.tagName.toLowerCase();
    const inner = (): string => render(el.childNodes as Child[], depth + 1);
    switch (tag) {
      case 'br': out += '\n'; break;
      case 'p': out += `${inner()}\n\n`; break;
      case 'blockquote': out += `${quoted(inner())}\n\n`; break;
      case 'ul': case 'ol': out += `${inner()}\n`; break;
      case 'li': out += `- ${inner().trim()}\n`; break;
      case 'a': {
        const label = inner().replace(/\s+/g, ' ').trim();
        const href = el.attrs.find((a) => a.name.toLowerCase() === 'href')?.value ?? '';
        out += href ? (label && label !== href ? `${label} (${href})` : href) : label;
        break;
      }
      default: out += inner();
    }
  }
  return out;
}

/** A plain text as the HTML of the closed list: one paragraph per block of lines. */
export function plainTextToHtml(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p>${escapeHtml(block).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function quoted(text: string): string {
  return text.replace(/\n+$/, '').split('\n').map((line) => (line.trim() ? `> ${line.trimEnd()}` : '>')).join('\n');
}

/** One text a body and its quote can be cut and compared by: no stray spaces, no empty runs. */
function normalize(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').split('\n').map((line) => line.replace(/[ \t]+/g, ' ').trimEnd());
  const out: string[] = [];
  for (const line of lines) {
    if (!line.trim() && (!out.length || !out[out.length - 1]!.trim())) continue;
    out.push(line);
  }
  while (out.length && !out[out.length - 1]!.trim()) out.pop();
  return out.join('\n');
}
