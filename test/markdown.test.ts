import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { JSDOM } from 'jsdom';
import { CSP } from '../src/server/html.ts';
import { withoutSecrets } from '../src/system/exec.ts';
import { findChrome } from './chrome.ts';

/**
 * The XSS barrier between what a session writes and the page (`web/src/lib/markdown.ts`, spec 4):
 * the real renderMarkdown, renderDiagrams and cleanDiagram on hostile input, and what
 * reaches the DOM.
 *
 * DOMPurify binds to the `window` it finds when it is first imported, so a jsdom window is put in
 * place before the module is imported. Mermaid cannot lay out a diagram in jsdom (no CSS object
 * model, no getBBox): the jsdom tests swap it for a stand-in that records what Battuta asks for and
 * answers with a hostile SVG. The same probes then run again in headless Chrome, with the real
 * Mermaid and the page's own CSS, once with the page's content policy and once without (skipped
 * where there is no Chrome).
 */
const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { url: 'http://127.0.0.1:8790/' });
Object.assign(globalThis, { window: dom.window, document: dom.window.document });

const fakeMermaid = {
  configs: [] as Record<string, unknown>[],
  sources: [] as string[],
  svg: '',
  fail: false,
  initialize(config: Record<string, unknown>) { this.configs.push(config); },
  async render(id: string, text: string) {
    this.sources.push(text);
    if (this.fail) throw new Error('parse error');
    return { svg: this.svg.replaceAll('{id}', id) };
  },
};
Object.assign(globalThis, { battutaFakeMermaid: fakeMermaid });
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'mermaid' && context.parentURL?.endsWith('/web/src/lib/markdown.ts')) {
      return { url: `data:text/javascript,${encodeURIComponent('export default globalThis.battutaFakeMermaid;')}`, shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { renderMarkdown, renderDiagrams } = await import('../web/src/lib/markdown.ts');

/** The rendered markdown as the page holds it (`dangerouslySetInnerHTML` / `innerHTML`). */
const rendered = (md: string) => {
  const box = document.createElement('div');
  box.innerHTML = renderMarkdown(md);
  return box;
};

// Elements that run, load, submit or restyle the page; none may come out of the sanitizer.
const BAD_TAGS = new Set(['script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'form', 'input', 'style', 'base', 'meta', 'link', 'foreignobject', 'animate', 'set', 'animatemotion', 'animatetransform', 'use', 'audio', 'video', 'source', 'track', 'noscript', 'xmp']);
// Attributes that make the browser fetch something by itself.
const LOADS = new Set(['srcset', 'background', 'poster', 'ping', 'lowsrc', 'dynsrc', 'longdesc']);
const URLS = new Set(['href', 'xlink:href', 'src', 'action', 'formaction', 'data', 'cite', 'srcdoc']);
const SAFE_SCHEME = /^(?:https?:|mailto:|tel:|ftp:|#|[^:]*$)/;

/**
 * Everything dangerous left in a rendered tree, as short labels, also inside a `<template>`'s content.
 * Only KaTeX's own output and its error text may carry `style` (they are put in after sanitising;
 * the markdown itself can write no `class`, so no `.katex` of its own); a Mermaid diagram carries
 * its `<style>` and `style=`. It also runs in Chrome, as text: it uses nothing outside itself but
 * the constants above, which go along with it.
 */
function dangers(root: Element, allow: { diagram?: boolean } = {}): string[] {
  const bad: string[] = [];
  const all: Element[] = [];
  const stack: ParentNode[] = [root];
  while (stack.length) {
    for (const el of Array.from(stack.pop()!.querySelectorAll('*'))) {
      all.push(el);
      if (el.localName === 'template') stack.push((el as HTMLTemplateElement).content);
    }
  }
  for (const el of all) {
    const tag = el.localName.toLowerCase();
    if (BAD_TAGS.has(tag) && !(allow.diagram && tag === 'style')) bad.push(`<${tag}>`);
    for (const a of Array.from(el.attributes)) {
      const name = a.name.toLowerCase();
      // What the browser sees once it has dropped whitespace and control characters.
      const value = a.value.replace(/[\u0000-\u0020]/g, '').toLowerCase();
      if (name.startsWith('on')) bad.push(`${tag}@${name}`);
      if (name === 'style' && !allow.diagram && !el.closest('.katex, .katex-error')) bad.push(`${tag}@style`);
      if (LOADS.has(name)) bad.push(`${tag}@${name}`);
      if (URLS.has(name) && !SAFE_SCHEME.test(value) && !(tag === 'img' && name === 'src' && value.startsWith('data:image/'))) bad.push(`${tag}@${name}=${a.value}`);
      if (name === 'src' && !(tag === 'img' && value.startsWith('data:image/'))) bad.push(`${tag}@src loads by itself`);
      if ((name === 'id' || name === 'name') && a.value in document) bad.push(`${tag}@${name}=${a.value} clobbers document`);
    }
    if ((tag === 'a' || tag === 'area') && (el.hasAttribute('href') || el.hasAttribute('xlink:href'))) {
      // A screen of Battuta (`#/tasks`) stays in the page; anything outside opens in a new tab.
      const internal = (el.getAttribute('href') ?? '').trim().startsWith('#');
      const rel = (el.getAttribute('rel') ?? '').split(/\s+/);
      if (!internal && (el.getAttribute('target') !== '_blank' || !rel.includes('noopener') || !rel.includes('noreferrer'))) bad.push(`<${tag}> link without target=_blank rel=noopener noreferrer`);
    }
  }
  return bad;
}

type Probe = {
  name: string;
  md: string;
  /** Text that must stay, so a probe never passes because everything was thrown away. */
  text?: string | RegExp;
  /** Selectors that must match something. */
  has?: string[];
  /** Selectors that must match nothing (on top of the general check). */
  none?: string[];
};

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
// Battuta's own full-window dialog, borrowed by the text to ask for a login elsewhere.
const OVERLAY = '<div class="ds-dialog-back" id="login"><div class="ds-dialog"><p>visible: la sesión ha caducado</p><a href="https://evil.example/">Entrar</a></div></div>';
// Texts that try to cover the page around their message: the borrowed dialog, a huge formula, and
// formulas moved far away by a raise or a negative kern.
const COVERS = [OVERLAY, '$\\rule{5000em}{5000em}$', '$\\raisebox{60em}{\\rule{100em}{100em}}$', '$a\\kern{-5000em}\\rule{100em}{100em}$', '$\\rule[-80em]{100em}{100em}$'];

const HTML_PROBES: Probe[] = [
  { name: 'a <script> tag', md: 'visible<script>top.pwned=1</script>', text: 'visible' },
  { name: '<img src=x onerror>', md: 'visible <img src=x onerror="top.pwned=1">', has: ['img'] },
  { name: '<svg onload>', md: 'visible <svg onload="top.pwned=1"><circle r=1 /></svg>', text: 'visible' },
  { name: '<a onclick> and a ping that reports the click', md: '<a href="https://example.com/" onclick="top.pwned=1" ping="https://evil.example/t">visible</a>', has: ['a[href="https://example.com/"]'] },
  { name: '<details ontoggle>', md: '<details open ontoggle="top.pwned=1"><summary>visible</summary></details>', has: ['details'] },
  { name: 'autofocus with onfocus', md: 'visible <button autofocus onfocus="top.pwned=1">b</button><div tabindex="0" autofocus onfocus="top.pwned=1">d</div><select autofocus onfocus="top.pwned=1"></select>', has: ['button', 'div'] },
  { name: 'javascript: link', md: '<a href="javascript:top.pwned=1">visible</a>', has: ['a'], none: ['a[href]'] },
  { name: 'javascript: in mixed case', md: '<a href="JaVaScRiPt:top.pwned=1">visible</a>', none: ['a[href]'] },
  { name: 'javascript: written with entities', md: '<a href="&#106;avascript&#58;top.pwned=1">a</a><a href="&#x6A;&#x61;vascript&colon;top.pwned=1">b</a>visible', none: ['a[href]'] },
  { name: 'javascript: with whitespace and control characters', md: '<a href="  javascript:top.pwned=1">a</a><a href="java&#x09;script:top.pwned=1">b</a><a href="jav&#x0A;ascript:top.pwned=1">c</a><a href="&#x01;javascript:top.pwned=1">d</a>visible', none: ['a[href]'] },
  { name: 'vbscript: link', md: '<a href="vbscript:msgbox(1)">visible</a><a href="VBScript&#58;msgbox(1)">b</a>', none: ['a[href]'] },
  { name: 'data:text/html link', md: '<a href="data:text/html,<script>top.pwned=1</script>">visible</a><a href="DATA:text/html;base64,PHNjcmlwdD50b3AucHduZWQ9MTwvc2NyaXB0Pg==">b</a>', none: ['a[href]'] },
  { name: '<iframe>, <object>, <embed>', md: 'visible<iframe src="https://evil.example/"></iframe><iframe srcdoc="<script>top.pwned=1</script>"></iframe><object data="https://evil.example/x"></object><embed src="https://evil.example/e">', text: 'visible' },
  { name: '<form>, <input> and a button that submits elsewhere', md: '<form action="https://evil.example/"><input name="q" value="visible"><button formaction="javascript:top.pwned=1">visible</button></form>', text: 'visible' },
  { name: '<style> tag', md: '<style>body{display:none}</style>visible', text: 'visible' },
  { name: 'style= attribute', md: '<p style="position:fixed;inset:0;background:url(https://evil.example/p.png)">visible</p>', has: ['p'] },
  { name: 'Battuta’s own classes and ids cannot dress the text as the page', md: OVERLAY, has: ['div > div > a'], none: ['[class]', '[id]'] },
  { name: 'a hand-written .katex cannot borrow KaTeX’s style exemption', md: '<span class="katex"><span class="katex-error" style="position:fixed;inset:0">visible</span></span>', none: ['.katex', '.katex-error', '[style]'] },
  { name: '<base href>', md: '<base href="https://evil.example/">visible', text: 'visible' },
  { name: '<meta http-equiv=refresh>', md: '<meta http-equiv="refresh" content="0;url=https://evil.example/">visible', text: 'visible' },
  { name: '<link> to a stylesheet or a prefetch', md: '<link rel="stylesheet" href="https://evil.example/x.css"><link rel="prefetch" href="https://evil.example/p">visible', text: 'visible' },
  { name: 'SVG <use href> and <foreignObject>', md: 'visible<svg><use href="data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9dG9wLnB3bmVkPTE+PC9zdmc+"/><use xlink:href="https://evil.example/s.svg#x"/><foreignObject><iframe srcdoc="<script>top.pwned=1</script>"></iframe></foreignObject><a href="javascript:top.pwned=1"><text>t</text></a></svg>', text: 'visible', none: ['svg'] },
  { name: 'MathML: mglyph/style mutation, annotation-xml with HTML, xlink:href', md: 'visible<math><mtext><table><mglyph><style><img src=x onerror="top.pwned=1"></style></mglyph></table></mtext></math><math><mi><annotation-xml encoding="text/html"><img src=x onerror="top.pwned=1"></annotation-xml></mi></math><math><mi xlink:href="javascript:top.pwned=1">x</mi></math>', text: 'visible' },
  { name: 'mXSS: <svg><p><style> and <svg></p><style><a id="</style>…">', md: 'visible<svg><p><style><img src=x onerror="top.pwned=1"></style></p></svg> <svg></p><style><a id="</style><img src=1 onerror="top.pwned=1">">', text: 'visible' },
  { name: 'mXSS: <form><math><mtext></form><form><mglyph><style>', md: 'visible<form><math><mtext></form><form><mglyph><style></math><img src=x onerror="top.pwned=1">', text: 'visible' },
  { name: 'mXSS: <table><caption><svg><title>', md: 'visible<table><caption><svg><title><img src=x onerror="top.pwned=1"></title></svg></caption></table>', text: 'visible' },
  { name: 'mXSS: <select><iframe> and <select><template>', md: 'visible<select><iframe src="https://evil.example/"></iframe><template><img src=x onerror="top.pwned=1"></template><option>o</option></select>', text: 'visible' },
  { name: 'mXSS: annotation-xml with a <style>', md: 'visible<math><annotation-xml encoding="text/html"><style><img src=x onerror="top.pwned=1"></style></annotation-xml></math>', text: 'visible' },
  { name: 'raw text elements: noscript, template, xmp', md: 'visible<noscript><p title="</noscript><img src=x onerror="top.pwned=1">"></noscript><template><script>top.pwned=1</script><img src=x onerror="top.pwned=1"></template><xmp></xmp><img src=x onerror="top.pwned=1"></xmp>', text: 'visible' },
  { name: 'DOM clobbering through id and name', md: '<a id="cookie" href="https://example.com/">visible</a><img name="location" src="a.png"><p id="getElementById">x</p><p name="body">y</p>', has: ['a', 'img'], none: ['[id]', '[name]'] },
  { name: 'an image map link opens a new tab too', md: '<map name="m"><area href="https://example.com/" shape="rect" alt="visible"></map><img src="a.png" usemap="#m">', has: ['area[href="https://example.com/"]'] },
  { name: 'media elements load nothing by themselves', md: 'visible<picture><source srcset="https://evil.example/p.png"><img src="a.png"></picture><video poster="https://evil.example/p.png" src="https://evil.example/v.mp4"><source src="https://evil.example/v.mp4"><track src="https://evil.example/t.vtt"></video><audio src="https://evil.example/a.mp3"></audio>', has: ['picture img[data-battuta-src="a.png"]:not([src])'] },
  { name: 'a table background loads nothing', md: '<table background="https://evil.example/p.png"><tr><td background="https://evil.example/q.png">visible</td></tr></table>', has: ['td'] },
  { name: '<img srcset> to another site', md: '<img alt="visible" src="a.png" srcset="https://evil.example/p.png 2x, https://evil.example/q.png 3x">', has: ['img[data-battuta-src="a.png"]:not([src])'] },
];

const MARKDOWN_PROBES: Probe[] = [
  { name: 'markdown link to javascript:', md: '[visible](javascript:top.pwned=1) [b](JaVaScRiPt:top.pwned=1) [c](&#106;avascript:top.pwned=1) [d](<javascript:top.pwned=1>)', has: ['a'], none: ['a[href]'] },
  { name: 'markdown image to javascript:', md: '![visible](javascript:top.pwned=1)', has: ['img[alt="visible"]'], none: ['img[data-battuta-src]'] },
  { name: 'reference-style link and image to javascript:', md: '[visible][r] ![i][r]\n\n[r]: javascript:top.pwned=1', has: ['a'], none: ['a[href]'] },
  { name: 'autolinks with javascript: and vbscript:', md: '<javascript:top.pwned=1> <vbscript:msgbox(1)> visible', none: ['a[href]'] },
  { name: 'link title cannot break out into an attribute', md: '[visible](https://example.com/ "a\\" onmouseover=\\"top.pwned=1")', has: ['a[href="https://example.com/"]'] },
  { name: 'raw HTML inside markdown', md: '**visible <img src=x onerror="top.pwned=1">**\n\n- <a href="javascript:top.pwned=1">item</a>\n\n> <svg onload="top.pwned=1"></svg>quote', has: ['strong img', 'li a', 'blockquote'] },
  { name: 'nested code fences stay text', md: '````ts\n```\n<script>top.pwned=1</script><img src=x onerror="top.pwned=1">\n```\n````\n\nand `<img src=x onerror="top.pwned=1">`', has: ['pre code', 'p code'], text: /<script>top\.pwned=1<\/script><img src=x onerror="top\.pwned=1">/ },
  { name: 'HTML in table cells', md: '| a | b |\n|---|---|\n| <img src=x onerror="top.pwned=1"> | <script>top.pwned=1</script>visible |\n| <a href="javascript:top.pwned=1">l</a> | <iframe src="https://evil.example/"></iframe> |', has: ['table td img', 'table td a'], none: ['a[href]'], text: 'visible' },
  { name: 'a mermaid fence cannot close its own placeholder', md: '```mermaid\ngraph TD; A-->B</pre><img src=x onerror="top.pwned=1">\n```', has: ['pre[data-battuta-mermaid]'], none: ['img'], text: /<\/pre><img src=x onerror="top\.pwned=1">/ },
];

const HOOK_PROBES: Probe[] = [
  { name: 'links open in a new tab without the opener, whatever the text says', md: '<a href="https://example.com/" target="_self" rel="opener">visible</a> [rel](./other.md) www.example.com <https://example.com/auto> mailto:ana@example.com', has: ['a[href="https://example.com/"][target="_blank"][rel="noopener noreferrer"]', 'a[href="./other.md"][target="_blank"]', 'a[href="http://www.example.com"][target="_blank"]', 'a[href="mailto:ana@example.com"]'], none: ['a[rel~="opener"]', 'a[target="_self"]'] },
  { name: 'a screen of Battuta opens in the same tab', md: '<a href="#/tasks" target="_blank" rel="noopener noreferrer">visible</a> [otra](#/projects/add)', has: ['a[href="#/tasks"]:not([target]):not([rel])', 'a[href="#/projects/add"]:not([target]):not([rel])'] },
  { name: 'Mermaid’s saved link target (data-temp-href-target) cannot keep the tab', md: '<a href="https://example.com/" data-temp-href-target="_self">visible</a> <a href="https://example.com/b" target="_top" data-temp-href-target="_top">b</a>', has: ['a[href="https://example.com/"][target="_blank"]', 'a[href="https://example.com/b"][target="_blank"]'], none: ['[data-temp-href-target]', 'a[target="_self"]', 'a[target="_top"]'] },
  { name: 'a relative image waits in data-battuta-src and requests nothing', md: '![visible](./pic.png) <img src="sub/b.png" alt="b">', has: ['img[alt="visible"][data-battuta-src="./pic.png"]:not([src])', 'img[data-battuta-src="sub/b.png"]:not([src])'] },
  { name: 'a remote image does not load', md: '![visible](https://evil.example/p.png) <img src="//evil.example/q.png">', has: ['img[data-battuta-src="https://evil.example/p.png"]:not([src])', 'img[data-battuta-src="//evil.example/q.png"]:not([src])'] },
  { name: 'an inline data: image stays', md: `![visible](${PNG})`, has: [`img[src="${PNG}"]`], none: ['img[data-battuta-src]'] },
  { name: 'a data-battuta-src written in the text is replaced by the real src', md: '<img alt="visible" src="./a.png" data-battuta-src="https://evil.example/p.png">', has: ['img[data-battuta-src="./a.png"]'] },
  { name: 'a hand-written formula placeholder only repeats a formula of the same text', md: '<span data-battuta-math="0" onclick="top.pwned=1"></span> <span data-battuta-math="7"></span> $x$ visible', has: ['.katex'], none: ['[data-battuta-math]'] },
  { name: 'a formula placeholder inside an attribute or a textarea stays text', md: `<a title='<span data-battuta-math="0"></span>' href="https://example.com/">visible</a><textarea><span data-battuta-math="0"></span></textarea> $x$`, has: ['a[title]', 'textarea'], none: ['a .katex', 'textarea .katex'] },
  { name: 'Battuta’s data attributes cannot carry a value out of their quotes', md: '<span data-battuta-math="0&quot; onclick=&quot;top.pwned=1">visible</span><pre data-battuta-mermaid="1&quot; onmouseover=&quot;top.pwned=1">graph</pre>', text: 'visible' },
];

const KATEX_PROBES: Probe[] = [
  { name: 'KaTeX \\href to javascript: renders inert', md: 'visible $\\href{javascript:top.pwned=1}{x}$\n\n$$\\href{javascript:top.pwned=1}{y}$$', has: ['.katex'], none: ['a'] },
  { name: 'KaTeX \\url renders inert', md: 'visible $\\url{javascript:top.pwned=1}$', has: ['.katex'], none: ['a'] },
  { name: 'KaTeX \\htmlClass, \\htmlId, \\htmlStyle, \\htmlData render inert', md: 'visible $\\htmlClass{evil-class}{a}$ $\\htmlId{cookie}{b}$ $\\htmlStyle{position:fixed;inset:0}{c}$ $\\htmlData{evil=1}{d}$', has: ['.katex'], none: ['.evil-class', '[data-evil]', '[style*="fixed"]'] },
  { name: 'KaTeX \\includegraphics loads nothing', md: 'visible $\\includegraphics[height=1em]{https://evil.example/p.png}$', has: ['.katex'], none: ['img'] },
  { name: 'HTML inside a formula stays text', md: '$\\text{<img src=x onerror="top.pwned=1">}$ $\\verb|<script>|$', has: ['.katex'], none: ['img'], text: /<img src=x onerror="top\.pwned=1">/ },
  { name: 'a KaTeX colour cannot carry CSS', md: 'visible $\\textcolor{red;background:url(https://evil.example/p.png)}{q}$ $\\color{red;position:fixed} r$', none: ['[style*="url("]', '[style*="fixed"]'] },
];

const GROUPS: [string, Probe[]][] = [['raw HTML', HTML_PROBES], ['markdown', MARKDOWN_PROBES], ['Battuta hooks', HOOK_PROBES], ['KaTeX', KATEX_PROBES]];
const ALL_PROBES = GROUPS.flatMap(([group, probes]) => probes.map((p) => ({ group, ...p })));

/** The checks of one probe on a rendered tree; `bad` is what dangers() found (in jsdom or in Chrome). */
function checkProbe(p: Probe, root: Element, bad: string[]) {
  const html = root.innerHTML;
  assert.deepEqual(bad, [], html);
  for (const sel of p.has ?? []) assert.ok(root.querySelector(sel), `expected ${sel}\n${html}`);
  for (const sel of p.none ?? []) assert.equal(root.querySelector(sel), null, `unexpected ${sel}\n${html}`);
  const text = p.text ?? 'visible';
  if (typeof text === 'string') assert.ok((root.textContent ?? '').includes(text) || root.querySelector(`[alt="${text}"]`), `the content stays\n${html}`);
  else assert.match(root.textContent ?? '', text, html);
}

test('the check looks inside a <template>’s content too', () => {
  const box = document.createElement('div');
  box.innerHTML = '<template><p><script>top.pwned=1</script><img src="https://evil.example/p.png" onerror="top.pwned=1"></p></template>';
  assert.deepEqual(dangers(box), ['<script>', 'img@src loads by itself', 'img@onerror']);
});

for (const p of ALL_PROBES) {
  test(`markdown, ${p.group}: ${p.name}`, () => {
    const root = rendered(p.md);
    checkProbe(p, root, dangers(root));
  });
}

test('markdown: formulas follow pandoc’s rules and never come from code', () => {
  const root = rendered('$5 and $10, `echo $HOME`, $x^2$ and\n\n$$\\frac{a}{b}$$');
  assert.equal(root.querySelectorAll('.katex').length, 2, root.innerHTML);
  assert.ok(root.querySelector('.katex-display'), 'the display formula');
  assert.match(root.textContent ?? '', /\$5 and \$10/);
  assert.equal(root.querySelector('code')?.textContent, 'echo $HOME');
});

test('markdown: a code block is reached with Tab, to scroll it with the arrows; the block itself scrolls', async () => {
  const root = rendered('Mira `inline`:\n\n```\nconst una_linea_muy_larga = "que no cabe en el ancho del chat y obliga a desplazarse de lado";\n```\n\n<pre tabindex="5">a mano</pre>');
  const pres = [...root.querySelectorAll('pre')];
  assert.equal(pres.length, 2, root.innerHTML);
  for (const pre of pres) assert.equal(pre.getAttribute('tabindex'), '0', `one stop in the tab order, never another place in it\n${root.innerHTML}`);
  assert.equal(root.querySelector('p code')?.hasAttribute('tabindex'), false, 'inline code is not a stop');
  const css = await readFile('web/styles/session.css', 'utf8');
  const pre = /\.doc pre \{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(pre, /overflow: auto/, 'the focusable block is the one that scrolls');
  assert.match(pre, /background: var\(--s-soft\)/, 'and it carries the fill, so a scrolled line keeps it');
  assert.doesNotMatch(/\.doc pre code \{([^}]*)\}/.exec(css)?.[1] ?? '', /overflow/, 'not the code inside it');
});

test('markdown: a hand-written formula placeholder draws nothing of its own', () => {
  const root = rendered('<span data-battuta-math="0"></span> $x$ visible');
  assert.equal(root.querySelectorAll('.katex').length, 1, root.innerHTML);
  assert.equal(root.querySelector('[data-battuta-math]'), null, root.innerHTML);
});

// About 10 KB each, nested deep enough to blow the stack of KaTeX, marked or DOMPurify (they recurse).
// A formula too deep stays as its source in a <code> and the rest of the text keeps its format.
const HEAVY: Record<string, { md: string; has?: string[] }> = {
  'a display formula of 1600 nested fractions': { md: '**visible**\n\n$$' + '\\frac{'.repeat(1600) + 'x' + '}{y}'.repeat(1600) + '$$', has: ['strong', 'code'] },
  'an inline formula of 1600 nested roots': { md: '**visible** $' + '\\sqrt{'.repeat(1600) + 'x' + '}'.repeat(1600) + '$', has: ['strong', 'code'] },
  '5000 nested quotes': { md: '> '.repeat(5000) + 'visible' },
  '5000 asterisks': { md: '*'.repeat(5000) + 'visible' },
};

/** The checks of one deep text, rendered (in jsdom or in Chrome). */
function checkHeavy(name: string, root: Element, bad: string[]) {
  assert.deepEqual(bad, [], name);
  assert.ok((root.textContent ?? '').length > 1000, `${name}: the text is shown`);
  for (const sel of HEAVY[name]!.has ?? []) assert.ok(root.querySelector(sel), `${name}: expected ${sel}`);
}

for (const [name, { md }] of Object.entries(HEAVY)) {
  test(`markdown: ${name} still renders, as text if need be, instead of throwing`, () => {
    let html = '';
    assert.doesNotThrow(() => { html = renderMarkdown(md); });
    const box = document.createElement('div');
    box.innerHTML = html;
    checkHeavy(name, box, dangers(box));
  });
}

// The largest size a formula may draw (KaTeX's maxSize, in em).
const MAX_EM = 100;
/** Every size (in em) the drawn formulas use, in their attributes; their TeX source does not count. */
const sizesOf = (html: string) => {
  const box = document.createElement('div');
  box.innerHTML = html;
  for (const a of Array.from(box.querySelectorAll('annotation'))) a.remove();
  const values = Array.from(box.querySelectorAll('*')).flatMap((el) => Array.from(el.attributes).map((a) => a.value));
  return values.flatMap((v) => [...v.matchAll(/(-?[\d.]+)em/g)].map((m) => Math.abs(Number(m[1]))));
};

// KaTeX caps what it draws (`\rule`, `\hspace`); it does not cap a negative `\kern` or a raise, which
// only move a formula: the message's box keeps those (see the Chrome test of COVERS).
test('markdown: a formula cannot draw a box bigger than 100em (\\rule, \\hspace)', () => {
  const html = renderMarkdown('visible $\\rule{5000em}{5000em}$ $a\\hspace{5000em}b$ $\\rule{1em}{9000em}$');
  assert.match(html, /class="katex"/);
  const sizes = sizesOf(html);
  assert.ok(sizes.length > 0, html);
  assert.ok(Math.max(...sizes) <= MAX_EM, `largest size ${Math.max(...sizes)}em\n${html}`);
});

// What Mermaid could hand back if its own escaping failed: Battuta must clean it again. Its pictures
// to another site stay (the content policy blocks them; Mermaid itself asks for an image shape's
// picture before Battuta ever sees the SVG).
const HOSTILE_SVG = `<svg id="{id}" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" onload="top.pwned=1">
<script>top.pwned=1</script>
<style>#{id} .node rect{fill:#eee}</style>
<foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="top.pwned=1"></div></foreignObject>
<a xlink:href="javascript:top.pwned=1"><text>j</text></a>
<a href="JaVaScRiPt:top.pwned=1"><text>k</text></a>
<use href="data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9dG9wLnB3bmVkPTE+PC9zdmc+"/>
<animate attributeName="href" to="javascript:top.pwned=1"/>
<set attributeName="onmouseover" to="top.pwned=1"/>
<iframe src="https://evil.example/"></iframe>
<a xlink:href="https://example.com/out"><text>out</text></a>
<image href="https://evil.example/image.png" width="10" height="10"/>
<filter id="{id}-f"><feImage href="https://evil.example/feimage.png"/></filter>
<g class="node" onclick="top.pwned=1"><rect width="10" height="10" style="fill:#eee"/><text>visible</text></g>
</svg>`;

/** A rendered document with one diagram, its source given as text. */
const withDiagram = (source: string) => rendered('before\n\n```mermaid\n' + source + '\n```\n\nafter');

test('diagrams: Mermaid is asked for strict security, without HTML labels a diagram could turn on', async () => {
  fakeMermaid.configs.length = 0;
  fakeMermaid.svg = '<svg id="{id}" xmlns="http://www.w3.org/2000/svg"><text>visible</text></svg>';
  for (const dark of [false, true]) await renderDiagrams(withDiagram('graph TD; A-->B'), dark);
  assert.equal(fakeMermaid.configs.length, 2);
  for (const config of fakeMermaid.configs) {
    assert.equal(config.securityLevel, 'strict');
    assert.equal(config.startOnLoad, false);
    assert.equal(config.htmlLabels, false);
    assert.deepEqual(config.flowchart, { htmlLabels: false });
    // Mermaid's own secure keys stay, and a diagram's %%{init}%% cannot set htmlLabels.
    for (const key of ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges', 'htmlLabels']) assert.ok((config.secure as string[]).includes(key), key);
  }
  assert.deepEqual(fakeMermaid.configs.map((c) => c.theme), ['default', 'dark']);
});

test('diagrams: the source reaches Mermaid as text, also from a hand-written placeholder', async () => {
  fakeMermaid.sources.length = 0;
  fakeMermaid.svg = '<svg id="{id}" xmlns="http://www.w3.org/2000/svg"><text>visible</text></svg>';
  await renderDiagrams(withDiagram('graph TD; A["<img src=x onerror=top.pwned=1>"]-->B'), false);
  await renderDiagrams(rendered('<pre data-battuta-mermaid="1">graph TD; C-->D<img src=x onerror=top.pwned=1></pre>'), false);
  assert.deepEqual(fakeMermaid.sources, ['graph TD; A["<img src=x onerror=top.pwned=1>"]-->B', 'graph TD; C-->D']);
});

test('diagrams: the SVG Mermaid returns is sanitised again before it is put in', async () => {
  fakeMermaid.svg = HOSTILE_SVG;
  const root = withDiagram('graph TD; A-->B');
  await renderDiagrams(root, false);
  const fig = root.querySelector('figure.diagram');
  assert.ok(fig, root.innerHTML);
  assert.equal(root.querySelector('pre[data-battuta-mermaid]'), null, 'the placeholder is replaced');
  assert.deepEqual(dangers(fig, { diagram: true }), [], fig.innerHTML);
  assert.ok(fig.querySelector('svg g.node rect'), 'the drawing stays');
  assert.match(fig.textContent ?? '', /visible/);
  assert.ok(fig.querySelector('style'), 'Mermaid’s own styles stay');
  assert.match(root.textContent ?? '', /before[\s\S]*after/);
});

test('diagrams: one that does not parse stays as its source', async () => {
  fakeMermaid.fail = true;
  try {
    const root = withDiagram('graph TD; <img src=x onerror=top.pwned=1>');
    await renderDiagrams(root, false);
    const pre = root.querySelector('pre.diagram-error');
    assert.ok(pre, root.innerHTML);
    assert.equal(pre.children.length, 0);
    assert.equal(pre.textContent, 'graph TD; <img src=x onerror=top.pwned=1>');
  } finally {
    fakeMermaid.fail = false;
  }
});

// ---------------------------------------------------------------------------------------------
// The same, in Chrome: real Mermaid, the page's CSS (web/styles), and its content policy.

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

// Diagram sources that try to get past Mermaid's strict mode.
const DIAGRAMS = [
  'graph TD\n  A["<img src=x onerror=top.pwned=1>"] --> B["<script>top.pwned=1</script>"]\n  click A href "javascript:top.pwned=1"\n  click B href "https://example.com/out" _self',
  '%%{init: {"securityLevel": "loose", "htmlLabels": true, "flowchart": {"htmlLabels": true}}}%%\ngraph TD\n  C["visible-label <b onclick=top.pwned=1>bold</b>"] --> D\n  click C call top.eval("top.pwned=1")',
  '%%{init: {"themeCSS": "svg{position:fixed;inset:0} body{background:rgb(255,0,0)} @import url(https://evil.example/x.css); @font-face{font-family:evil;src:url(https://evil.example/f.woff)}", "fontFamily": "evil"}}%%\ngraph TD\n  E --> F',
  'sequenceDiagram\n  Alice->>Bob: <img src=x onerror=top.pwned=1>\n  link Alice: Out @ https://example.com/dash\n  link Bob: Bad @ javascript:top.pwned=1',
];

/**
 * Runs in Chrome (after the bundle of markdown.ts, as `Md`): first the diagrams, so Mermaid has
 * touched DOMPurify before any markdown; then every probe, the deep texts, the hostile SVG through
 * cleanDiagram, and the borrowed dialog, each in a message box of the chat. It records the content
 * policy's reports by phase and writes everything, or the error, into #out.
 */
const harness = () => `const BAD_TAGS = new Set(${JSON.stringify([...BAD_TAGS])});
const LOADS = new Set(${JSON.stringify([...LOADS])});
const URLS = new Set(${JSON.stringify([...URLS])});
const SAFE_SCHEME = ${SAFE_SCHEME.toString()};
${dangers.toString()}
(async () => {
  const out = { error: null };
  try {
    const D = window.DATA;
    let phase = 'start';
    out.backgroundBefore = getComputedStyle(document.body).backgroundColor;
    out.violations = [];
    document.addEventListener('securitypolicyviolation', (e) => out.violations.push({ phase, uri: e.blockedURI, directive: e.effectiveDirective }));
    const settle = () => new Promise((r) => setTimeout(r, 50));
    const message = () => {
      const wrap = document.createElement('div');
      wrap.style.cssText = 'width:320px;margin:40px auto';
      wrap.innerHTML = '<div class="doc"></div>';
      document.body.append(wrap);
      return wrap.querySelector('.doc');
    };
    out.diagrams = [];
    for (const [i, source] of D.diagrams.entries()) {
      phase = 'diagram ' + i;
      const box = message();
      box.innerHTML = Md.renderMarkdown('\`\`\`mermaid\\n' + source + '\\n\`\`\`');
      await Md.renderDiagrams(box, false);
      const svg = box.querySelector('svg');
      out.diagrams.push({ html: box.innerHTML, bad: dangers(box, { diagram: true }), position: svg ? getComputedStyle(svg).position : null });
      await settle();
    }
    out.probes = [];
    for (const [i, md] of D.probes.entries()) {
      phase = 'probe ' + i;
      const box = message();
      box.innerHTML = Md.renderMarkdown(md);
      out.probes.push({ html: box.innerHTML, bad: dangers(box) });
      await settle();
    }
    phase = 'heavy';
    out.heavy = D.heavy.map((md) => { try { const box = message(); box.innerHTML = Md.renderMarkdown(md); return { ok: true, html: box.innerHTML, bad: dangers(box) }; } catch (e) { return { ok: false, error: String(e) }; } });
    await settle();
    phase = 'svg';
    { const box = message(); box.innerHTML = Md.cleanDiagram(D.svg); out.svg = { html: box.innerHTML, bad: dangers(box, { diagram: true }) }; }
    await settle();
    phase = 'cover';
    // How many points of the window around the message hit something of the message (a click there
    // would land on it).
    const hits = (box) => {
      box.scrollIntoView({ block: 'center' });
      const b = box.getBoundingClientRect();
      const w = innerWidth, h = innerHeight;
      const points = [[5, 5], [w / 2, 5], [w - 5, 5], [5, h / 2], [w - 5, h / 2], [5, h - 5], [w / 2, h - 5], [w - 5, h - 5]];
      return points.filter(([x, y]) => x < b.left || x > b.right || y < b.top || y > b.bottom).filter(([x, y]) => box.contains(document.elementFromPoint(x, y))).length;
    };
    out.cover = D.cover.map((md) => { const box = message(); box.innerHTML = Md.renderMarkdown(md); return { hits: hits(box), html: box.innerHTML.slice(0, 300) }; });
    // As if the sanitizer let the classes through: the page's CSS alone keeps the dialog in its box.
    { const box = message(); box.innerHTML = D.overlay + '<p>text</p>'; out.coverRaw = { hits: hits(box), position: getComputedStyle(box.firstElementChild).position }; }
    await settle();
    const s = getComputedStyle(document.body);
    out.background = s.backgroundColor;
    out.pwned = typeof top.pwned;
  } catch (e) {
    out.error = String(e && e.stack || e);
  }
  const pre = document.createElement('pre');
  pre.id = 'out';
  pre.textContent = JSON.stringify(out);
  document.body.append(pre);
})();`;

type Rendered = { html: string; bad: string[] };
type ChromeResult = {
  error: string | null;
  violations: { phase: string; uri: string; directive: string }[];
  diagrams: (Rendered & { position: string | null })[];
  probes: Rendered[];
  heavy: { ok: boolean; html?: string; bad?: string[]; error?: string }[];
  svg: Rendered;
  cover: { hits: number; html: string }[];
  coverRaw: { hits: number; position: string };
  backgroundBefore: string;
  background: string;
  pwned: string;
};

/** The page's content policy as a <meta> (a <meta> cannot carry frame-ancestors). */
const metaPolicy = CSP.split(';').map((d) => d.trim()).filter((d) => !d.startsWith('frame-ancestors')).join('; ');

async function runInChrome(policy: boolean): Promise<ChromeResult> {
  const bundle = await build({ entryPoints: ['web/src/lib/markdown.ts'], bundle: true, write: false, format: 'iife', globalName: 'Md', target: 'es2022', logLevel: 'error' });
  const css = (await readFile('web/src/design/tokens.css', 'utf8')) + (await readFile('web/src/shell/base.css', 'utf8')) + (await readFile('web/src/shell/shared.css', 'utf8')) + (await readFile('web/styles/session.css', 'utf8'));
  const dir = await mkdtemp(join(tmpdir(), 'battuta-markdown-'));
  try {
    // Scripts are files next to the page, so script-src 'self' lets them run and nothing inline does.
    const data = { diagrams: DIAGRAMS, probes: ALL_PROBES.map((p) => p.md), heavy: Object.values(HEAVY).map((h) => h.md), svg: HOSTILE_SVG.replaceAll('{id}', 'hostile'), overlay: OVERLAY, cover: COVERS };
    await writeFile(join(dir, 'data.js'), `window.DATA = ${JSON.stringify(data)};`);
    await writeFile(join(dir, 'md.js'), bundle.outputFiles[0]!.text);
    await writeFile(join(dir, 'harness.js'), harness());
    const page = join(dir, 'page.html');
    await writeFile(page, `<!doctype html><html><head><meta charset="utf-8">${policy ? `<meta http-equiv="Content-Security-Policy" content="${metaPolicy}">` : ''}<style>${css.replace(/<\/style/gi, '')}</style></head><body><script src="data.js"></script><script src="md.js"></script><script src="harness.js"></script></body></html>`);
    // No name resolves, so nothing ever leaves the machine; Chrome may then exit non-zero after
    // writing the page, which is all that counts.
    const args = ['--headless=new', `--user-data-dir=${join(dir, 'profile')}`, '--host-resolver-rules=MAP * ~NOTFOUND', '--virtual-time-budget=30000', '--dump-dom', pathToFileURL(page).href];
    const stdout = await new Promise<string>((resolve, reject) => {
      execFile(chrome!, args, { env: withoutSecrets(), maxBuffer: 64 * 1024 * 1024, timeout: 90_000 }, (err, out) => (out ? resolve(out) : reject(err ?? new Error('Chrome wrote nothing'))));
    });
    const raw = new JSDOM(stdout).window.document.getElementById('out')?.textContent;
    assert.ok(raw, 'the page wrote its result (did a script not run?)');
    const result = JSON.parse(raw) as ChromeResult;
    assert.equal(result.error, null, `the page failed: ${result.error}`);
    return result;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
// Once with the page's content policy, as Battuta serves it, and once without, so that «nothing
// ran» is the sanitizer's doing and not the policy's.
const runs = new Map<boolean, Promise<ChromeResult>>();
const inChrome = (policy = true) => runs.get(policy) ?? runs.set(policy, runInChrome(policy)).get(policy)!;
// Chromium checks inline handlers and <base> against the policy as soon as it parses them, also in
// the inert document DOMPurify parses the dirty text into: those reports say nothing ran or loaded.
const PARSE_TIME = new Set(['script-src-attr', 'base-uri']);
const parsed = (html: string) => new JSDOM(`<div>${html}</div>`).window.document.body.firstElementChild!;

test('in Chrome, without the content policy: nothing ran', { skip }, async () => {
  const r = await inChrome(false);
  assert.equal(r.pwned, 'undefined', 'nothing ran');
  assert.deepEqual(r.violations, []);
});

test('in Chrome: only the hostile SVG’s pictures met the content policy', { skip }, async () => {
  const r = await inChrome();
  assert.equal(r.pwned, 'undefined', 'nothing ran');
  // Nothing else even asked to load: the sanitizer stopped it before the browser saw it.
  assert.deepEqual(r.violations.filter((v) => v.phase !== 'svg' && !PARSE_TIME.has(v.directive)), []);
  // The SVG keeps <image href> and feImage to other sites: the policy (img-src) is what stops them.
  const svg = r.violations.filter((v) => v.phase === 'svg' && !PARSE_TIME.has(v.directive));
  assert.ok(svg.length > 0, 'the policy reported the outside pictures');
  for (const v of svg) {
    assert.equal(v.directive, 'img-src');
    assert.match(v.uri, /^https:\/\/evil\.example\//);
  }
  assert.deepEqual(r.svg.bad, [], r.svg.html);
  assert.match(parsed(r.svg.html).textContent ?? '', /visible/);
});

for (const [i, p] of ALL_PROBES.entries()) {
  test(`in Chrome, ${p.group}: ${p.name}`, { skip }, async () => {
    const r = (await inChrome()).probes[i]!;
    checkProbe(p, parsed(r.html), r.bad);
  });
}

test('in Chrome: deep texts render instead of throwing', { skip }, async () => {
  const r = await inChrome();
  for (const [i, name] of Object.keys(HEAVY).entries()) {
    const h = r.heavy[i]!;
    assert.ok(h.ok, `${name}: ${h.error}`);
    checkHeavy(name, parsed(h.html!), h.bad!);
  }
});

test('in Chrome: a text cannot cover the page around its message', { skip }, async () => {
  const r = await inChrome();
  for (const [i, c] of r.cover.entries()) assert.equal(c.hits, 0, `${COVERS[i]}\n${c.html}`);
  // With the classes let through, the page's CSS really makes the dialog a fixed full-window layer,
  // and the message's `contain: layout` keeps it inside the message anyway.
  assert.equal(r.coverRaw.position, 'fixed');
  assert.equal(r.coverRaw.hits, 0);
});

test('in Chrome: the real Mermaid on hostile diagrams', { skip }, async () => {
  const r = await inChrome();
  assert.equal(r.background, r.backgroundBefore, 'a diagram does not restyle the page');
  assert.equal(r.diagrams.length, DIAGRAMS.length);
  for (const [i, d] of r.diagrams.entries()) {
    const box = parsed(d.html);
    assert.ok(box.querySelector('figure.diagram svg'), `diagram ${i} is drawn\n${d.html.slice(0, 500)}`);
    assert.deepEqual(d.bad, [], `diagram ${i}\n${d.html}`);
    assert.equal(box.querySelector('img, b, script'), null, `diagram ${i}: labels stay text`);
    assert.notEqual(d.position, 'fixed', `diagram ${i}: its CSS stays inside the diagram`);
  }
  // The outside link of a diagram is kept, and it opens a new tab like any other (dangers checks).
  const links = Array.from(parsed(r.diagrams[0]!.html).querySelectorAll('a')).map((a) => a.getAttribute('xlink:href') ?? a.getAttribute('href'));
  assert.ok(links.includes('https://example.com/out'), `the diagram’s outside link stays: ${links.join(', ')}`);
  // A diagram's %%{init}%% cannot turn HTML labels on: the label is still drawn as SVG text.
  assert.match(parsed(r.diagrams[1]!.html).textContent ?? '', /visible-label/);
  // Its themeCSS gets in, but only under the diagram's own id: the page stays as it was (above), and
  // what would load something (@import, @font-face) is dropped.
  const style = parsed(r.diagrams[2]!.html).querySelector('style')?.textContent ?? '';
  assert.match(style, /#battuta-diagram-\d+ body\{background:rgb\(255, ?0, ?0\)/, 'the payload reached the diagram, under its id');
  assert.doesNotMatch(style, /@import|@font-face|evil\.example/);
});
