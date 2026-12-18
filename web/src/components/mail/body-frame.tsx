import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { MAIL_BODY_DROP_TAGS, MAIL_BODY_KEEP_ATTRS, MAIL_BODY_KEEP_TAGS, MAIL_BODY_MAX_HEIGHT, MAIL_BODY_MEDIA_TAGS, safeInlineStyle } from '../../../../src/shared/mail-html.ts';

/** No scripts, no same origin: the body route's document cannot reach the page even if it wanted to. */
export const MAIL_SANDBOX = 'allow-popups allow-popups-to-escape-sandbox';

const SAFE_HREF = /^(?:https?:\/\/|mailto:)/i;
const SAFE_SRC = /^https:\/\//i;

/**
 * A defense-in-depth copy of a node already cleaned by the server: only the allowed tags, attributes
 * and CSS of the shared list enter the off-screen measurement, never a script, an event handler or a
 * URL the server would refuse.
 */
function safeNode(node: Node, show: boolean): Node | null {
  if (node.nodeType === 3) return document.createTextNode(node.textContent ?? '');
  if (node.nodeType !== 1) return null;
  const el = node as Element;
  const tag = el.tagName.toLowerCase();
  if (MAIL_BODY_DROP_TAGS.has(tag)) return null;
  if (MAIL_BODY_MEDIA_TAGS.has(tag)) {
    if (!show || tag === 'img') {
      if (tag === 'img' && show && SAFE_SRC.test((el.getAttribute('src') ?? '').trim())) {
        // Falls through to the normal element copy.
      } else return null;
    } else {
      const frag = document.createDocumentFragment();
      for (const child of [...el.childNodes]) {
        const copy = safeNode(child, show);
        if (copy) frag.append(copy);
      }
      return frag.childNodes.length ? frag : null;
    }
  }
  if (!MAIL_BODY_KEEP_TAGS.has(tag)) {
    const frag = document.createDocumentFragment();
    for (const child of [...el.childNodes]) {
      const copy = safeNode(child, show);
      if (copy) frag.append(copy);
    }
    return frag.childNodes.length ? frag : null;
  }
  const out = document.createElement(tag);
  for (const attr of [...el.attributes]) {
    const name = attr.name.toLowerCase();
    if (name === 'style') {
      const style = safeInlineStyle(attr.value);
      if (style) out.setAttribute('style', style);
      continue;
    }
    if (name === 'href' && tag === 'a') {
      const href = attr.value.trim();
      if (SAFE_HREF.test(href)) out.setAttribute('href', href);
      continue;
    }
    if (name === 'src' && tag === 'img') {
      const src = attr.value.trim();
      if (SAFE_SRC.test(src)) out.setAttribute('src', src);
      continue;
    }
    if (MAIL_BODY_KEEP_ATTRS.has(name)) out.setAttribute(name, attr.value);
  }
  if (tag === 'a' && out.hasAttribute('href')) {
    out.setAttribute('target', '_blank');
    out.setAttribute('rel', 'noopener noreferrer');
  }
  if (tag === 'img') out.setAttribute('referrerpolicy', 'no-referrer');
  for (const child of [...el.childNodes]) {
    const copy = safeNode(child, show);
    if (copy) out.append(copy);
  }
  return out;
}

/**
 * An email's HTML body in its sandboxed iframe, as tall as the content so the thread has the one
 * scroll. The sandbox without same-origin cannot be measured from the page, so the same sanitized
 * document is laid out off-screen in a closed shadow root, with a client-side copy of the shared
 * allowlist, and only its height is used. When remote images are shown, the page's CSP would block
 * them in that copy, so the frame stays at its bounded height with its own scroll. The visible body
 * still comes from the body route with its own CSP and sandbox.
 */
export function MailBodyFrame({ src, title, show }: { src: string; title: string; show: boolean }): VNode {
  const [height, setHeight] = useState<number | null>(null);
  const [width, setWidth] = useState(0);
  const frameWrap = useRef<HTMLDivElement>(null);
  const measureHost = useRef<HTMLDivElement>(null);
  // A closed shadow root is not readable through host.shadowRoot; keep the one created for this host.
  const measureShadow = useRef<ShadowRoot | null>(null);

  useEffect(() => {
    const el = frameWrap.current;
    if (!el || document.documentElement.getBoundingClientRect().width === 0) return;
    const update = (): void => setWidth(Math.ceil(el.getBoundingClientRect().width));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    window.addEventListener('resize', update);
    return () => { ro.disconnect(); window.removeEventListener('resize', update); };
  }, []);

  useEffect(() => {
    setHeight(null);
    const host = measureHost.current;
    if (!src || !host || document.documentElement.getBoundingClientRect().width === 0) return;
    if (typeof host.attachShadow !== 'function') return;
    const stop = new AbortController();
    let dispose: (() => void) | null = null;
    void fetch(src, { signal: stop.signal, credentials: 'same-origin' })
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status));
        return response.text();
      })
      .then((text) => {
        if (stop.signal.aborted) return;
        const doc = new DOMParser().parseFromString(text, 'text/html');
        // While images are shown this copy would ask the page for https images, which the page's
        // CSP refuses: its height would be shorter than the frame's. Keep the bounded fallback
        // until there is a safe way to measure images.
        if (show && doc.querySelector('img')) return;
        const css = doc.querySelector('head style')?.textContent ?? '';
        const shadow = measureShadow.current ??= host.attachShadow({ mode: 'closed' });
        shadow.replaceChildren();
        const style = document.createElement('style');
        style.textContent = css;
        shadow.append(style);
        const wrap = document.createElement('div');
        wrap.className = 'mail-body';
        const fragment = document.createDocumentFragment();
        for (const child of [...doc.body.childNodes]) {
          const copy = safeNode(child, show);
          if (copy) fragment.append(copy);
        }
        wrap.append(fragment);
        shadow.append(wrap);
        let frame = 0;
        const update = (): void => {
          if (stop.signal.aborted) return;
          const measured = Math.min(MAIL_BODY_MAX_HEIGHT, Math.ceil(wrap.getBoundingClientRect().height));
          if (measured > 0) setHeight((old) => (old === measured ? old : measured));
        };
        const schedule = (): void => {
          if (frame) return;
          frame = requestAnimationFrame(() => { frame = 0; update(); });
        };
        for (const img of wrap.querySelectorAll('img')) {
          img.addEventListener('load', schedule);
          img.addEventListener('error', schedule);
        }
        const ro = new ResizeObserver(schedule);
        ro.observe(wrap);
        void document.fonts?.ready.then(schedule);
        schedule();
        dispose = () => { if (frame) cancelAnimationFrame(frame); ro.disconnect(); };
      })
      .catch(() => { /* keep the bounded fallback height and its own scroll */ });
    return () => { stop.abort(); dispose?.(); };
  }, [src, show]);

  return (
    <div ref={frameWrap} class="bt-mail-frame-wrap">
      <iframe
        key={show ? `images-${src}` : `hidden-${src}`}
        class={`bt-mail-frame${height === null ? ' is-unmeasured' : ''}`}
        sandbox={MAIL_SANDBOX}
        src={src}
        title={title}
        style={height !== null ? { height: `${height}px` } : undefined}
      />
      <div
        ref={measureHost}
        class="bt-mail-measure"
        aria-hidden="true"
        style={width ? { width: `${width}px` } : undefined}
      />
    </div>
  );
}
