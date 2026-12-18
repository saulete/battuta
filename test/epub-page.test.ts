import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { build } from 'esbuild';
import { withoutSecrets } from '../src/system/exec.ts';
import { findChrome } from './chrome.ts';
import { exitOf, tempDir } from './helpers.ts';

/**
 * The epub chapter sanitiser (`web/src/lib/formats/epub-page.ts`) in a
 * real browser: headless Chrome over the DevTools protocol, as `scripts/screenshot.ts` does. Each
 * hostile chapter is cleaned, then read again as text/html, as the frame reads it, and checked.
 * Skipped where there is no Chrome.
 */
const chrome = await findChrome();

const XHTML = (body: string, head = '') => `<?xml version="1.0" encoding="UTF-8"?>\n<html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title>${head}</head><body>${body}</body></html>`;
const SVG = 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
const FIXTURES: { name: string; text: string; css?: string }[] = [
  {
    name: 'uppercase in XHTML (not HTML elements there, but they would be once written out)',
    text: XHTML('<META HTTP-EQUIV="refresh" CONTENT="0;url=https://evil.example/"/><SCRIPT>top.pwned=1</SCRIPT><IFRAME SRC="https://evil.example/"></IFRAME><OBJECT DATA="https://evil.example/x"></OBJECT><BASE HREF="https://evil.example/"/><LINK REL="stylesheet" HREF="https://evil.example/x.css"/><p ONCLICK="top.pwned=1">visible</p><a HREF="javascript:top.pwned=1">j</a><EMBED SRC="https://evil.example/e"/>'),
  },
  {
    name: 'uppercase in HTML',
    text: '<p>visible<p ONCLICK=top.pwned=1><A HREF="JaVaScRiPt:top.pwned=1">x</A><SCRIPT>top.pwned=1</SCRIPT><IMG SRC=x ONERROR=top.pwned=1><FORM ACTION="https://evil.example"><BUTTON FORMACTION="https://evil.example">b</BUTTON></FORM>',
  },
  {
    name: 'SVG: script, xlink:href, use, foreignObject with an iframe srcdoc, animation that sets a link',
    text: XHTML(`<p>visible</p><svg ${SVG}><script>top.pwned=1</script><a xlink:href="javascript:top.pwned=1"><text>t</text></a><use href="#x" xlink:href="data:image/svg+xml,&lt;svg onload=top.pwned=1&gt;"/><foreignObject><iframe xmlns="http://www.w3.org/1999/xhtml" srcdoc="&lt;script&gt;top.pwned=1&lt;/script&gt;"/></foreignObject><animate attributeName="href" to="javascript:top.pwned=1"/><set attributeName="onmouseover" to="top.pwned=1"/><image href="ok.png"/><image xlink:href="https://tracker.example/i.png"/></svg>`),
  },
  {
    name: 'a style that closes itself (in the chapter and in its stylesheet)',
    text: XHTML('<style>p{color:red}&lt;/style&gt;&lt;script&gt;top.pwned=1&lt;/script&gt;</style><p>visible</p>', '<link rel="stylesheet" href="a.css"/><style>&lt;/style&gt;&lt;meta http-equiv="refresh" content="0;url=https://evil.example/"&gt;</style>'),
    css: 'p{}</style><script>top.pwned=2</script><meta http-equiv=refresh content="0;url=https://evil.example/">',
  },
  {
    name: 'raw text: noscript, template, textarea, xmp',
    text: '<p>visible</p><noscript><p title="</noscript><img src=x onerror=top.pwned=1>"></noscript><template><script>top.pwned=1</script></template><textarea></textarea><script>top.pwned=1</script></textarea><xmp></xmp><script>top.pwned=1</script></xmp>',
  },
  {
    name: 'mutation XSS through math and svg',
    text: '<p>visible</p><math><mtext><table><mglyph><style><img src=x onerror=top.pwned=1></style></mglyph></table></mtext></math><math><mi><annotation-xml encoding="text/html"><svg><foreignObject><img src=x onerror=top.pwned=1></foreignObject></svg></annotation-xml></mi></math><svg></p><style><a id="</style><img src=1 onerror=top.pwned=1>">',
  },
  {
    name: 'MathML keeps its formula (semantics unwrapped, annotations out); an SVG icon keeps its #id use',
    text: XHTML(`<p>visible</p><math xmlns="http://www.w3.org/1998/Math/MathML"><semantics><mrow><mi>x</mi><mo>+</mo><mn>1</mn></mrow><annotation encoding="application/x-tex">tex-source</annotation><annotation-xml encoding="text/html"><p>dup</p></annotation-xml></semantics></math><svg ${SVG}><symbol id="icon"><circle r="1"/></symbol><use href="#icon"/><use xlink:href="#icon"/><use href="other.svg#icon"/></svg>`),
  },
  {
    name: 'what is kept: web links (without target), checked pictures; trackers go',
    text: XHTML('<p>visible <a href="https://example.com/x" target="_top">web</a> <a href="mailto:ana@example.com">correo</a> <img src="ok.png" alt="a"/> <img src="https://tracker.example/p.gif"/> <img src="ok.png" srcset="https://tracker.example/p.gif 2x"/> <a href="ch2.xhtml#n">dentro</a></p>'),
  },
];

/** Runs in the page: cleans each chapter and checks what the frame would read. */
async function inPage(fixtures: typeof FIXTURES) {
  const g = globalThis as unknown as { EpubPage: typeof import('../web/src/lib/formats/epub-page.ts') };
  const BAD = new Set(['script', 'meta', 'iframe', 'object', 'embed', 'base', 'link', 'template', 'frame', 'frameset', 'foreignobject', 'noscript', 'textarea', 'xmp', 'animate', 'set', 'form', 'button', 'semantics', 'annotation', 'annotation-xml']);
  const out = [];
  for (const f of fixtures) {
    const page = await g.EpubPage.chapterPage(f.text, 'T', {
      css: async () => f.css ?? null,
      picture: async (ref) => (ref === 'ok.png' ? 'data:image/png;base64,iVBORw0KGgo=' : null),
    });
    const doc = new DOMParser().parseFromString(page, 'text/html');
    const bad: string[] = [];
    for (const el of Array.from(doc.querySelectorAll('*'))) {
      const tag = el.localName.toLowerCase();
      if (BAD.has(tag)) bad.push(`<${tag}>`);
      for (const a of Array.from(el.attributes)) {
        const name = a.localName.toLowerCase();
        if (name.startsWith('on')) bad.push(`${tag}@${name}`);
        const sameDoc = tag === 'use' && name === 'href' && /^#[A-Za-z_][\w.:-]*$/.test(a.value);
        if ((/href$|^(src|srcset|srcdoc|action|formaction|data|to|values|from)$/.test(name)) && !sameDoc && !/^(https?:|mailto:|data:image\/)/i.test(a.value.trim())) bad.push(`${tag}@${name}=${a.value}`);
        if (name === 'target') bad.push(`${tag}@target`);
      }
    }
    for (const s of Array.from(doc.querySelectorAll('style'))) if ((s.textContent ?? '').includes('</')) bad.push('style with </');
    out.push({ name: f.name, bad, page, text: doc.body?.textContent ?? '' });
  }
  return out;
}

test('epub chapters: nothing that runs, loads or points elsewhere survives, as the frame reads them', { skip: !chrome && 'no Chrome here' }, async () => {
  const bundle = await build({ entryPoints: ['web/src/lib/formats/epub-page.ts'], bundle: true, write: false, format: 'iife', globalName: 'EpubPage', target: 'es2022', logLevel: 'error' });
  const profile = await tempDir('battuta-epub-');
  const proc = spawn(chrome!, ['--headless=new', `--user-data-dir=${profile.dir}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], env: withoutSecrets() });
  try {
    const wsUrl = await new Promise<string>((resolve, reject) => {
      let err = '';
      proc.stderr!.on('data', (d: Buffer) => { err += d; const m = /DevTools listening on (ws:\/\/\S+)/.exec(err); if (m) resolve(m[1]!); });
      setTimeout(() => reject(new Error('chrome did not start')), 20_000);
    });
    const port = new URL(wsUrl).port;
    const targets = await (await fetch(`http://127.0.0.1:${port}/json`)).json() as { type: string; webSocketDebuggerUrl: string }[];
    const ws = new WebSocket(targets.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r));
    let id = 0;
    const waiting = new Map<number, (v: { result?: { value?: unknown }; exceptionDetails?: unknown }) => void>();
    ws.addEventListener('message', (e) => { const m = JSON.parse(String(e.data)) as { id?: number; result?: never }; if (m.id) waiting.get(m.id)?.(m.result ?? {}); });
    const evaluate = async (expression: string) => {
      const r = await new Promise<{ result?: { value?: unknown }; exceptionDetails?: unknown }>((res) => { const n = ++id; waiting.set(n, res); ws.send(JSON.stringify({ id: n, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } })); });
      if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
      return r.result?.value;
    };
    await evaluate(bundle.outputFiles[0]!.text);
    const results = await evaluate(`(${inPage.toString()})(${JSON.stringify(FIXTURES)})`) as { name: string; bad: string[]; page: string; text: string }[];
    assert.equal(results.length, FIXTURES.length);
    for (const r of results) {
      assert.deepEqual(r.bad, [], `${r.name}\n${r.page}`);
      assert.match(r.text, /visible/, `${r.name}: the content stays`);
    }
    assert.equal(await evaluate('typeof top.pwned'), 'undefined', 'nothing ran while cleaning');
    const kept = results.at(-1)!.page;
    assert.match(kept, /href="https:\/\/example\.com\/x"/);
    assert.match(kept, /href="mailto:ana@example\.com"/);
    assert.match(kept, /rel="noopener noreferrer"/);
    assert.equal((kept.match(/src="data:image\/png;base64,/g) ?? []).length, 2);
    assert.doesNotMatch(kept, /tracker\.example|ch2\.xhtml/);
    assert.match(results[2]!.page, /<image href="data:image\/png;base64,iVBORw0KGgo="/, 'the SVG picture of the book is kept');
    const math = results.find((r) => r.name.startsWith('MathML'))!;
    assert.match(math.page, /<math[^>]*><mrow><mi>x<\/mi><mo>\+<\/mo><mn>1<\/mn><\/mrow><\/math>/, 'the formula stays, without its annotations');
    assert.doesNotMatch(math.text, /dup|tex-source/);
    // A use of the same page stays (href or xlink:href); one of another file loses its link.
    assert.equal((math.page.match(/<use (xlink:)?href="#icon"><\/use>/g) ?? []).length, 2);
    assert.equal((math.page.match(/<use><\/use>/g) ?? []).length, 1);
    // A picture's stand-in never reaches the page.
    for (const r of results) assert.doesNotMatch(r.page, /base64,[0-9a-f]{32}\d+x/);
    ws.close();
  } finally {
    // Chrome is gone before its profile goes: one still closing writes into it again.
    proc.kill();
    await Promise.race([exitOf(proc), new Promise((r) => setTimeout(r, 5000).unref())]);
    await profile.cleanup().catch(() => {});
  }
});
