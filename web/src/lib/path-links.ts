import { findPathRefs, parsePathRef, type PathRef } from '../file-paths.ts';
import { hrefRef } from '../../../src/shared/path-refs.ts';

/**
 * The paths of a finished answer become buttons that open them in Ficheros at their line (issue
 * 115): a code span that is a path (`src/app.ts:42`), a link to a file of the folder
 * (`[app.ts:42](src/app.ts#L42)`, which as a web link would open a broken page), and a path with a
 * folder or a line in running text. Code blocks, web links, formulas and diagrams are left alone.
 */
const SKIP = 'a, pre, button, kbd, .katex, figure, [data-battuta-mermaid], [data-battuta-path]';

function button(ref: PathRef, title: string): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'path-ref';
  b.title = title;
  b.dataset.battutaPath = ref.path;
  if (ref.line) b.dataset.battutaLine = String(ref.line);
  if (ref.col) b.dataset.battutaCol = String(ref.col);
  return b;
}

export function linkPaths(root: HTMLElement, title: string): void {
  for (const code of Array.from(root.querySelectorAll('code'))) {
    if (code.parentElement?.closest(SKIP)) continue;
    const ref = parsePathRef(code.textContent ?? '');
    if (!ref) continue;
    const b = button(ref, title);
    code.replaceWith(b);
    b.append(code);
  }
  for (const a of Array.from(root.querySelectorAll('a[href]'))) {
    const ref = hrefRef(a.getAttribute('href') ?? '');
    if (!ref || a.parentElement?.closest(SKIP)) continue;
    const b = button(ref, title);
    b.append(...Array.from(a.childNodes));
    a.replaceWith(b);
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    if (!el || el.closest(SKIP) || el.closest('code')) continue;
    texts.push(n as Text);
  }
  for (const node of texts) {
    const text = node.data;
    const refs = findPathRefs(text);
    if (!refs.length) continue;
    const frag = document.createDocumentFragment();
    let at = 0;
    for (const r of refs) {
      if (r.start > at) frag.append(text.slice(at, r.start));
      const b = button(r, title);
      b.textContent = text.slice(r.start, r.end);
      frag.append(b);
      at = r.end;
    }
    if (at < text.length) frag.append(text.slice(at));
    node.replaceWith(frag);
  }
}

/** The path a clicked button of `linkPaths` names, or null when the click was elsewhere. */
export function pathRefAt(target: EventTarget | null): PathRef | null {
  const el = target instanceof Element ? target.closest<HTMLElement>('[data-battuta-path]') : null;
  if (!el) return null;
  const line = Number(el.dataset.battutaLine) || undefined;
  const col = Number(el.dataset.battutaCol) || undefined;
  return { path: el.dataset.battutaPath!, ...(line ? { line } : {}), ...(col ? { col } : {}) };
}
