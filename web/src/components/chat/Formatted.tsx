import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { t } from '../../store.ts';
import { linkPaths, pathRefAt } from '../../lib/path-links.ts';
import { drawPictures, openNamed } from '../../linked-files.ts';
import { openRef } from './chat-shared.ts';

/** Markdown for finished answers: the module is loaded once, the first time a chat is shown. */
let md: ((s: string) => string) | null = null;
const mdReady = import('../../lib/markdown.ts').then((m) => { md = m.renderMarkdown; }).catch(() => {});

/**
 * A finished text formatted like the engine's answers (sanitised HTML from the markdown module), with
 * the files it names linked to Ficheros and its diagrams drawn; plain text while it streams or until
 * the module loads. The answers and the messages from another session use it. `msg`: an answer's
 * message (its item's id before `#`): the documents and pictures it names open the original while it
 * is there and the copy of the end of its turn once it is gone (`linked-files.ts`), and its pictures
 * are drawn.
 */
export function Formatted({ text, plain, cwd, sessionId, msg, class: cls = 'text' }: { text: string; plain?: boolean; cwd: string; sessionId: string; msg?: string; class?: string }) {
  const tr = t.value;
  const [, ready] = useState(!!md);
  useEffect(() => { if (!md) void mdReady.then(() => ready(true)); }, []);
  const html = useMemo(() => (!plain && md ? md(text) : null), [text, plain, !!md]);
  const box = useRef<HTMLDivElement>(null);
  // The files it names open in Ficheros at their line.
  useEffect(() => { if (html && box.current) linkPaths(box.current, tr('session.openInFiles')); }, [html]);
  // Its pictures, read with the session (a bare address would ask the page's root and show nothing).
  useEffect(() => (html && box.current && msg ? drawPictures(box.current, msg, cwd, sessionId) : undefined), [html, msg]);
  // Diagrams are drawn like in Ficheros (strict, sanitised).
  useEffect(() => {
    if (!html || !box.current || !html.includes('data-battuta-mermaid')) return;
    const dark = document.documentElement.dataset.theme === 'dark' || (document.documentElement.dataset.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
    void import('../../lib/markdown.ts').then((m) => m.renderDiagrams(box.current!, dark)).catch(() => {});
  }, [html]);
  return html !== null
    ? <div class={`${cls} doc`} ref={box} onClick={(e) => { const ref = pathRefAt(e.target); if (!ref) return; if (msg) void openNamed(ref, msg, cwd, sessionId, (r) => openRef(r, cwd, sessionId)); else openRef(ref, cwd, sessionId); }} dangerouslySetInnerHTML={{ __html: html }} />
    : <div class={cls}>{text}</div>;
}
