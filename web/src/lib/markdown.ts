import { marked, type TokenizerExtension, type RendererExtension } from 'marked';
import DOMPurify from 'dompurify';
import katex from 'katex';

/**
 * Markdown to safe HTML (spec 4). Formulas follow pandoc's rules — `$x$` with no space after the
 * opening `$` and no digit after the closing one, `$$…$$` for display — and never inside code, so
 * «$5 and $10» or `echo $HOME` stay text. The markdown is sanitised without
 * any style, class or id attribute; KaTeX's own output (trust: false) is put in afterwards.
 */
const escapeHtml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const formulas: string[] = [];
/** A mark for this render's placeholders: a hand-written one in the text cannot copy it. */
let mathMark = '';
const holder = (tex: string, display: boolean) => {
  let html: string;
  // KaTeX recurses: a formula nested too deep stays as its source instead of stopping the whole text.
  // No size in a formula (`\rule`, `\hspace`…) goes over 100em, so none can cover the page.
  try { html = katex.renderToString(tex, { displayMode: display, throwOnError: false, trust: false, strict: 'ignore', maxSize: 100 }); } catch { html = `<code>${escapeHtml(tex)}</code>`; }
  formulas.push(html);
  return `<span data-battuta-math="${mathMark}-${formulas.length - 1}"></span>`;
};

const blockMath: TokenizerExtension & RendererExtension = {
  name: 'blockMath', level: 'block',
  start: (src) => src.indexOf('$$'),
  tokenizer(src) {
    const m = /^\$\$([\s\S]+?)\$\$(?:\n|$)/.exec(src);
    return m ? { type: 'blockMath', raw: m[0], text: m[1]!.trim() } : undefined;
  },
  renderer: (t) => holder(String(t.text), true),
};

const inlineMath: TokenizerExtension & RendererExtension = {
  name: 'inlineMath', level: 'inline',
  start: (src) => src.indexOf('$'),
  tokenizer(src) {
    const m = /^\$(?!\s)([^$\n]+?)(?<!\s)\$(?!\d)/.exec(src);
    return m ? { type: 'inlineMath', raw: m[0], text: m[1]! } : undefined;
  },
  renderer: (t) => holder(String(t.text), false),
};

/**
 * Battuta's own sanitizer, apart from DOMPurify's shared one: Mermaid adds hooks to that one while it
 * draws (one of them puts back the `target` a link had, kept in `data-temp-href-target`), and they
 * would act on the markdown too.
 */
const purify = DOMPurify(window);

// Links open in a new tab and never hand Battuta's page to the site they open: those of the text, of
// an image map, and of a diagram (an SVG link is a lower-case `a`, and Mermaid writes `xlink:href`).
purify.addHook('afterSanitizeAttributes', (node) => {
  node.removeAttribute('data-temp-href-target');
  const tag = node.nodeName.toUpperCase();
  const href = node.getAttribute('href') || node.getAttribute('xlink:href');
  if ((tag === 'A' || tag === 'AREA') && href) {
    // A screen of Battuta is a place in this page: it opens where the person is, not in a new tab.
    if (href.trim().startsWith('#')) { node.removeAttribute('target'); node.removeAttribute('rel'); }
    else { node.setAttribute('target', '_blank'); node.setAttribute('rel', 'noopener noreferrer'); }
  }
});

marked.use({
  extensions: [blockMath, inlineMath],
  renderer: {
    // A ```mermaid block becomes a placeholder with its source as text; renderDiagrams() draws it.
    code({ text, lang }) {
      if ((lang ?? '').trim().toLowerCase() !== 'mermaid') return false;
      return `<pre data-battuta-mermaid="1">${escapeHtml(text)}</pre>`;
    },
  },
});

/**
 * An image of the document requests nothing by itself: its address moves to `data-battuta-src`, and
 * the Files panel loads it from the document's folder with the session (a bare `src` would ask the
 * page's root, without the session, and show a broken image). Inline `data:` images stay.
 */
const holdImages = (node: Element) => {
  if (node.nodeName !== 'IMG') return;
  node.removeAttribute('srcset');
  const src = node.getAttribute('src');
  if (!src || /^data:/i.test(src.trim())) return;
  node.removeAttribute('src');
  node.setAttribute('data-battuta-src', src);
};

/**
 * A code block scrolls sideways when its lines are long: it is one stop of Tab, so the keyboard can
 * reach it and scroll it with the arrows (WCAG 2.1.1). Always 0: the text never picks its place in the order.
 */
const codeStop = (node: Element) => {
  if (node.nodeName === 'PRE') node.setAttribute('tabindex', '0');
};

const afterAttributes = (node: Element) => {
  holdImages(node);
  codeStop(node);
};

export function renderMarkdown(src: string): string {
  formulas.length = 0;
  mathMark = globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
  try {
    const html = marked.parse(src, { async: false, gfm: true }) as string;
    purify.addHook('afterSanitizeAttributes', afterAttributes);
    let clean: string;
    try {
      // Audio, video and their sources, and the `background` of a table, would request their address
      // by themselves, as a bare `src` would; nothing in the page can load them with the session.
      // Without `class` and `id` the text cannot borrow the page's own looks (a full-window dialog).
      clean = purify.sanitize(html, { USE_PROFILES: { html: true }, FORBID_TAGS: ['style', 'form', 'input', 'audio', 'video', 'source', 'track'], FORBID_ATTR: ['style', 'background', 'class', 'id'], ADD_ATTR: ['data-battuta-math', 'data-battuta-mermaid'] });
    } finally {
      purify.removeHook('afterSanitizeAttributes', afterAttributes);
    }
    const mark = mathMark.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return clean
      .replace(new RegExp(`<span data-battuta-math="${mark}-(\\d+)"><\\/span>`, 'g'), (_, i: string) => formulas[Number(i)] ?? '')
      // A placeholder the text wrote itself is not one of ours: it draws nothing.
      .replace(/<span data-battuta-math="[^"]*"><\/span>/g, '');
  } catch {
    // The parser and the sanitizer recurse: a text nested too deep shows as it is, instead of
    // stopping the chat from painting.
    return `<pre>${escapeHtml(src)}</pre>`;
  }
}

/** A diagram's SVG, sanitised again: SVG only, with Mermaid's own `<style>` (scoped to its id). */
export const cleanDiagram = (svg: string): string => purify.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, ADD_TAGS: ['style'] });

let diagrams = 0;
/**
 * What a caller may change of a diagram's drawing without turning Mermaid's security off: the
 * colours (tokens of the page, for the flow's drawing) and whether it grows with its container or
 * keeps its natural size (the flow's drawing scrolls sideways on a phone instead).
 */
export interface DiagramOptions {
  themeVariables?: Record<string, string>;
  useMaxWidth?: boolean;
  /** The room between boxes and between rows of them, for a drawing that should stay contained. */
  nodeSpacing?: number;
  rankSpacing?: number;
}

/**
 * Draws the Mermaid diagrams of a rendered document (spec 6): loaded only when there is one,
 * «strict» security (no scripts, no clicks, labels escaped), and its SVG sanitised again before it is
 * put in. A diagram that does not parse stays as its source.
 */
export async function renderDiagrams(root: HTMLElement, dark: boolean, options: DiagramOptions = {}): Promise<void> {
  const blocks = [...root.querySelectorAll<HTMLElement>('pre[data-battuta-mermaid]')];
  if (!blocks.length) return;
  const mermaid = (await import('mermaid')).default;
  // A diagram's own `%%{init}%%` cannot turn HTML labels back on: `htmlLabels` joins Mermaid's secure
  // keys (its defaults kept), and it wins over `flowchart.htmlLabels`.
  mermaid.initialize({
    startOnLoad: false, securityLevel: 'strict', secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges', 'htmlLabels'],
    ...(options.themeVariables ? { theme: 'base', themeVariables: options.themeVariables } : { theme: dark ? 'dark' : 'default' }),
    htmlLabels: false,
    flowchart: {
      htmlLabels: false,
      ...(options.useMaxWidth === false ? { useMaxWidth: false } : {}),
      ...(options.nodeSpacing !== undefined ? { nodeSpacing: options.nodeSpacing } : {}),
      ...(options.rankSpacing !== undefined ? { rankSpacing: options.rankSpacing } : {}),
    },
  });
  for (const pre of blocks) {
    const source = pre.textContent ?? '';
    try {
      const { svg } = await mermaid.render(`battuta-diagram-${++diagrams}`, source);
      const fig = document.createElement('figure');
      fig.className = 'diagram';
      fig.innerHTML = cleanDiagram(svg);
      // Kept (as text) to draw it again in light colours for paper (`lightDiagrams`).
      fig.dataset.battutaMermaidSource = source;
      pre.replaceWith(fig);
    } catch {
      pre.classList.add('diagram-error');
    }
  }
}

/** The diagrams of a copy of a document drawn again in light colours (paper is white, spec 6). */
export async function lightDiagrams(root: HTMLElement): Promise<void> {
  for (const fig of root.querySelectorAll<HTMLElement>('figure.diagram[data-battuta-mermaid-source]')) {
    const pre = document.createElement('pre');
    pre.dataset.battutaMermaid = '1';
    pre.textContent = fig.dataset.battutaMermaidSource ?? '';
    fig.replaceWith(pre);
  }
  await renderDiagrams(root, false);
}
