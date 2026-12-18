import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';

/**
 * A task's brief or criteria as the house reads Markdown: the chat's own module and sanitiser, with
 * its links clickable. The whole text, not a card's cut phrase: the panel is where it is read.
 */
let md: ((s: string) => string) | null = null;
const ready = import('../lib/markdown.ts').then((m) => { md = m.renderMarkdown; }).catch(() => {});

export function TaskMarkdown({ text, class: cls }: { text: string; class?: string }): VNode {
  const [, loaded] = useState(!!md);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { void ready.then(() => loaded(true)); }, []);
  if (!md) return <div ref={ref} class={['bt-task-md', cls].filter(Boolean).join(' ')}>{text}</div>;
  return <div ref={ref} class={['bt-task-md', cls].filter(Boolean).join(' ')} dangerouslySetInnerHTML={{ __html: md(text) }} />;
}
