/**
 * A book's chapter as a page for the sandboxed frame (spec 6). Browser only (it uses
 * DOMParser, which neither runs nor loads anything).
 *
 * The chapter is first read as XHTML (or HTML when it is not well formed), its stylesheets put
 * inside and its pictures turned into data: URLs. Then it is written out and read again as HTML,
 * exactly as the frame will read it, and cleaned there: in XHTML `<SCRIPT>` is not a script, but
 * written out it would become one. That is repeated until reading it again changes nothing.
 *
 * What goes: scripts, frames, objects, forms, media, `meta`, `base`, `link`, raw-text elements,
 * SVG animation and foreign objects, and every attribute that points somewhere or handles an event,
 * except web and mail links on `a` and checked pictures as data: URLs. The frame's own policy
 * (`lib/formats/page.ts`) still applies on top.
 */
export interface PartLoader {
  /** A stylesheet the chapter links, by its `href` as written, or null. */
  css(href: string): Promise<string | null>;
  /** A picture by its `src` as written: a data: URL of a checked raster type, or null. */
  picture(ref: string): Promise<string | null>;
}

/** Elements a chapter never keeps (names as HTML reads them, lowercase). */
export const DROP = new Set([
  'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'form', 'base', 'meta', 'link', 'noscript', 'template',
  'xmp', 'noembed', 'noframes', 'plaintext', 'textarea', 'source', 'track', 'video', 'audio', 'portal', 'input', 'button', 'select',
  'foreignobject', 'animate', 'animatemotion', 'animatetransform', 'set', 'discard', 'handler', 'listener',
  'annotation', 'annotation-xml',
]);
/** MathML wrappers whose content is the formula: they go, what they hold stays. */
const UNWRAP = new Set(['semantics', 'maction']);
/** A link to an element of the same page (`<use href="#icon">`): harmless in the frame. */
const SAME_PAGE = /^#[A-Za-z_][\w.:-]*$/;
/** Attributes that point somewhere (in any namespace) or handle events. */
const POINTS = /href$|^(src|srcset|srcdoc|poster|background|action|formaction|data|ping|lowsrc|dynsrc|longdesc|usemap|codebase|cite|manifest|attributename|from|to|values|by|begin)$|^on/i;
const LINK = /^(https?:|mailto:)/i;
const PICTURE = /^data:image\/(png|jpeg|gif|webp);base64,[a-z0-9+/=]*$/i;
/** Inside a <style>, `</` would end it when the page is read again: written so it cannot. */
export const safeCss = (css: string) => css.replace(/<\//g, '<\\/');

/** Cleans a document read as HTML, in place. */
function clean(doc: Document): void {
  for (const el of Array.from(doc.querySelectorAll('*'))) {
    if (!el.isConnected) continue;
    if (DROP.has(el.localName.toLowerCase())) { el.remove(); continue; }
    if (UNWRAP.has(el.localName.toLowerCase())) { el.replaceWith(...Array.from(el.childNodes)); continue; }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.localName.toLowerCase();
      if (!POINTS.test(name)) continue;
      const tag = el.localName.toLowerCase();
      const value = attr.value.trim();
      const link = name === 'href' && !attr.namespaceURI && (tag === 'a' || tag === 'area') && LINK.test(value);
      const picture = ((tag === 'img' && name === 'src') || (tag === 'image' && name === 'href')) && PICTURE.test(value);
      const symbol = tag === 'use' && name === 'href' && SAME_PAGE.test(value);
      if (!link && !picture && !symbol) el.removeAttributeNode(attr);
    }
    if (el.localName.toLowerCase() === 'a') {
      // Links open in another tab without reaching back (the frame's <base target> says where).
      el.removeAttribute('target');
      if (el.hasAttribute('href')) el.setAttribute('rel', 'noopener noreferrer');
    }
  }
  for (const style of Array.from(doc.querySelectorAll('style'))) style.textContent = safeCss(style.textContent ?? '');
}

const html = (doc: Document) => `<!doctype html>${doc.documentElement.outerHTML}`;
const read = (text: string) => new DOMParser().parseFromString(text, 'text/html');

export async function chapterPage(text: string, title: string, load: PartLoader): Promise<string> {
  let src = new DOMParser().parseFromString(text, 'application/xhtml+xml');
  if (src.getElementsByTagName('parsererror').length) src = read(text);
  const out = document.implementation.createHTMLDocument(title);
  const addStyle = (css: string) => { const style = out.createElement('style'); style.textContent = safeCss(css); out.head.append(style); };
  for (const link of Array.from(src.getElementsByTagName('*')).filter((e) => e.localName.toLowerCase() === 'link')) {
    const rel = Array.from(link.attributes).find((a) => a.localName.toLowerCase() === 'rel')?.value ?? '';
    const href = Array.from(link.attributes).find((a) => a.localName.toLowerCase() === 'href')?.value;
    if (!/stylesheet/i.test(rel) || !href) continue;
    const css = await load.css(href).catch(() => null);
    if (css) addStyle(css);
  }
  const head = src.getElementsByTagName('head')[0] ?? src.getElementsByTagName('HEAD')[0];
  for (const style of head ? Array.from(head.children).filter((e) => e.localName.toLowerCase() === 'style') : []) addStyle(style.textContent ?? '');
  const body = src.body ?? src.getElementsByTagName('body')[0] ?? src.documentElement;
  for (const n of Array.from(body?.childNodes ?? [])) out.body.append(out.importNode(n, true));
  // The pictures, while the names are still as the chapter wrote them. Each gets a short stand-in
  // while the page is cleaned (megabytes of base64 are not read again each round), and its data:
  // URL once the page is clean.
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  const pictures = new Map<string, string>();
  for (const el of Array.from(out.body.getElementsByTagName('*'))) {
    const tag = el.localName.toLowerCase();
    if (tag !== 'img' && tag !== 'image') continue;
    const attr = Array.from(el.attributes).find((a) => (tag === 'img' ? a.localName.toLowerCase() === 'src' : a.localName.toLowerCase() === 'href'));
    const url = attr && !/^[a-z][a-z0-9+.-]*:/i.test(attr.value) ? await load.picture(attr.value).catch(() => null) : null;
    for (const a of Array.from(el.attributes)) if (/^(src|href|srcset)$/i.test(a.localName)) el.removeAttributeNode(a);
    if (url && PICTURE.test(url)) {
      const stand = `data:image/png;base64,${nonce}${pictures.size}x`;
      pictures.set(stand, url);
      el.setAttribute(tag === 'img' ? 'src' : 'href', stand);
    }
  }
  // Read again as the frame will, clean, and again until nothing changes (at most a few rounds).
  let page = html(out);
  for (let round = 0; round < 4; round++) {
    const doc = read(page);
    clean(doc);
    const next = html(doc);
    // Only base64 goes in, inside an attribute the cleaning kept: nothing to read again.
    if (next === page) return page.replace(new RegExp(`data:image/png;base64,${nonce}\\d+x`, 'g'), (m) => pictures.get(m) ?? '');
    page = next;
  }
  // Still changing: only its text is safe to show.
  const plain = document.implementation.createHTMLDocument(title);
  plain.body.textContent = read(page).body?.textContent ?? '';
  return html(plain);
}
