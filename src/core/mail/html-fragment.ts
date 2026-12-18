import { parseFragment, serialize, type DefaultTreeAdapterTypes } from 'parse5';

/**
 * An HTML fragment parsed and rebuilt in one iterative pass from an allowlist. Each node is visited
 * once, so unknown tags cannot make the work quadratic, and a subtree past `maxDepth` is dropped
 * instead of overflowing the stack. The caller decides which tags and attributes survive: the body
 * of a received message has its own list, and what Battuta sends has a shorter one.
 */
export type El = DefaultTreeAdapterTypes.Element;
export type Parent = DefaultTreeAdapterTypes.ParentNode;
export type Child = DefaultTreeAdapterTypes.ChildNode;
export type Attr = El['attrs'][number];

/** Deep nesting is a way to spend the server's main thread: beyond this the subtree is discarded. */
export const MAX_HTML_DEPTH = 256;

/** Their content is script, styles or another document: removed whole, never unwrapped. */
export const HTML_DROP_TAGS: ReadonlySet<string> = new Set([
  'applet', 'audio', 'base', 'canvas', 'embed', 'frame', 'frameset', 'head', 'iframe', 'link', 'map', 'math',
  'meta', 'noscript', 'object', 'script', 'select', 'style', 'svg', 'template', 'textarea', 'title', 'track',
  'video',
]);
/** Media that fetches from somewhere: never part of what Battuta sends, and only with consent on read. */
export const HTML_MEDIA_TAGS: ReadonlySet<string> = new Set(['img', 'picture', 'source']);

export interface HtmlFragmentPolicy {
  /** Tags that paint text or structure and are kept. Everything else is unwrapped, not dropped. */
  keep: ReadonlySet<string>;
  /** Tags removed whole: their content is script, styles or another document. */
  drop: ReadonlySet<string>;
  /** The attributes a kept tag may carry, already filtered by the caller. */
  attrs: (tag: string, attrs: Attr[]) => Attr[];
  /** Whether the element itself is kept (an image only from an allowed origin, say). */
  allow?: (tag: string, attrs: Attr[]) => boolean;
  /** A kept tag that is left without its meaning is unwrapped: its children stay, it does not. */
  unwrap?: (tag: string, attrs: Attr[]) => boolean;
  /** The tag this one becomes when it is kept: a `div` a paragraph, a `b` a `strong`. */
  map?: (tag: string) => string;
  maxDepth?: number;
}

export function sanitizeHtmlFragment(html: string, policy: HtmlFragmentPolicy): string {
  const input = parseFragment(html);
  const out: DefaultTreeAdapterTypes.DocumentFragment = { nodeName: '#document-fragment', childNodes: [] };
  const stack: Array<{ node: Child; parent: Parent; depth: number }> = [];
  const maxDepth = policy.maxDepth ?? MAX_HTML_DEPTH;
  const push = (children: Child[], parent: Parent, depth: number): void => {
    for (let at = children.length - 1; at >= 0; at--) stack.push({ node: children[at]!, parent, depth });
  };
  push(input.childNodes, out, 1);
  while (stack.length) {
    const { node, parent, depth } = stack.pop()!;
    if (depth > maxDepth) continue;
    if (node.nodeName === '#text') {
      parent.childNodes.push({ nodeName: '#text', value: (node as DefaultTreeAdapterTypes.TextNode).value, parentNode: parent });
      continue;
    }
    if (node.nodeName === '#comment' || node.nodeName === '#documentType') continue;
    const el = node as El;
    const tag = policy.map?.(el.tagName.toLowerCase()) ?? el.tagName.toLowerCase();
    if (policy.drop.has(tag) || (policy.allow && !policy.allow(tag, el.attrs))) continue;
    const attrs = policy.attrs(tag, el.attrs);
    if (!policy.keep.has(tag) || policy.unwrap?.(tag, attrs)) {
      // Unknown wrappers (<o:p>, <x-custom>) disappear; their children are visited once, in place.
      push(el.childNodes, parent, depth + 1);
      continue;
    }
    const kept: El = { nodeName: tag, tagName: tag, namespaceURI: el.namespaceURI, attrs, parentNode: parent, childNodes: [] };
    parent.childNodes.push(kept);
    push(el.childNodes, kept, depth + 1);
  }
  return serialize(out);
}
