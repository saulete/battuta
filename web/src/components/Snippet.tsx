import { marked } from '../usage.ts';

/** A search snippet with its matches marked; plain text only. */
export function Snippet({ text }: { text: string }) {
  return <span class="snippet">{marked(text).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}</span>;
}
