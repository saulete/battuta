import { useEffect, useState } from 'preact/hooks';

/**
 * The text a session left, formatted the way the chat formats it: the markdown module,
 * the same one and the same sanitiser as the chat, loaded the first time a card shows it. Cards are
 * not the place for a whole answer: it is cut, and «Ver en su chat» has the rest.
 */
let md: ((s: string) => string) | null = null;
const mdReady = import('../lib/markdown.ts').then((m) => { md = m.renderMarkdown; }).catch(() => {});
/** Longest text a card formats; the rest is in the chat. */
export const PHRASE_MAX = 600;

export function MarkdownText({ text }: { text: string }) {
  const [, ready] = useState(!!md);
  // Always subscribed, not only when the module is still missing: the import may land between the
  // render and this effect, and then nobody would re-render.
  useEffect(() => { void mdReady.then(() => ready(true)); }, []);
  const cut = text.length > PHRASE_MAX ? `${text.slice(0, PHRASE_MAX).trimEnd()}…` : text;
  if (!md) return <span>{cut}</span>;
  // A link inside the card is a link, not the whole card: its click must not open the session
  // behind it.
  const stopAtLink = (e: MouseEvent) => {
    if (e.target instanceof Element && e.target.closest('a')) e.stopPropagation();
  };
  return <div class="phrase-md" onClick={stopAtLink} dangerouslySetInnerHTML={{ __html: md(cut) }} />;
}
