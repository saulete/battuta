import DOMPurify from 'dompurify';

/**
 * The page's side of the closed list (outgoing-html/sanitize.ts on the server): a paste, a draft read
 * from the account or a signature is cleaned here before it enters the editor, and the server cleans
 * it once more before it leaves. DOMPurify does the tree; the hook keeps a link on http(s) or mailto.
 */
export const MAIL_HTML_TAGS = ['p', 'br', 'strong', 'em', 'b', 'i', 'ul', 'ol', 'li', 'a', 'blockquote'] as const;
const SAFE_HREF = /^(?:https?:\/\/|mailto:)/i;

// Battuta's own sanitizer, apart from DOMPurify's shared one: another screen adds hooks to that one
// while it draws, and they would act on a paste, a draft or a signature here too.
const purify = DOMPurify(window);

let hooked = false;
function purifier(): ReturnType<typeof DOMPurify> {
  if (!hooked) {
    purify.addHook('afterSanitizeAttributes', (node) => {
      if (node.tagName !== 'A') return;
      const href = endsTrimmed(node.getAttribute('href') ?? '');
      if (href !== null && SAFE_HREF.test(href)) node.setAttribute('href', href);
      else node.removeAttribute('href');
    });
    hooked = true;
  }
  return purify;
}

/**
 * What the editor and a read draft show: the closed list, nothing else. A paste from Word or a browser
 * spells them `<b>` and `<i>`; they are kept and said as the list says them, as the server does.
 */
export function cleanMailHtml(html: string): string {
  const clean = purifier().sanitize(html, {
    ALLOWED_TAGS: [...MAIL_HTML_TAGS],
    ALLOWED_ATTR: ['href'],
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
  return clean.replace(/<(\/?)b>/g, '<$1strong>').replace(/<(\/?)i>/g, '<$1em>').trim();
}

/**
 * A URL without the spaces and control characters at its ends, or null when one is left inside: a
 * hole in the middle is not mended into another address, the link is simply not one.
 */
function endsTrimmed(url: string): string | null {
  const clean = url.replace(/^[\s\u0000-\u001f\u007f-\u009f]+|[\s\u0000-\u001f\u007f-\u009f]+$/g, '');
  return /[\s\u0000-\u001f\u007f-\u009f]/.test(clean) ? null : clean;
}

/** The URL a link may take, as the server takes it: http, https or mailto, without controls. */
export function safeLink(url: string): string | null {
  const clean = endsTrimmed(url);
  return clean !== null && SAFE_HREF.test(clean) ? clean : null;
}

/** One text for the empty checks and the previews; the server makes the one that goes out. */
export function mailText(html: string): string {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    if (node.nodeType !== Node.ELEMENT_NODE) return '';
    const el = node as HTMLElement;
    const inner = (): string => [...el.childNodes].map(walk).join('');
    switch (el.tagName.toLowerCase()) {
      case 'br': return '\n';
      case 'p': return `${inner()}\n\n`;
      case 'blockquote': {
        const lines = inner().replace(/\n+$/, '').split('\n');
        return `${lines.map((line) => (line.trim() ? `> ${line}` : '>')).join('\n')}\n\n`;
      }
      case 'ul': case 'ol': return `${inner()}\n`;
      case 'li': return `- ${inner().trim()}\n`;
      case 'a': {
        const href = el.getAttribute('href') ?? '';
        const label = inner().replace(/\s+/g, ' ').trim();
        return href ? (label && label !== href ? `${label} (${href})` : href) : label;
      }
      default: return inner();
    }
  };
  return walk(doc.body)
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * The last blocks of an editor's HTML that are its signature: as many top-level nodes as the
 * signature Battuta put there has. The person may have changed them, and what is left is theirs.
 */
export function signatureTail(html: string, reference: string): string {
  if (!reference.trim()) return '';
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const want = new DOMParser().parseFromString(reference, 'text/html').body.childNodes.length;
  const nodes = [...doc.body.childNodes];
  if (!want || nodes.length < want) return '';
  const box = document.createElement('div');
  for (const node of nodes.slice(-want)) box.append(node.cloneNode(true));
  return box.innerHTML;
}

/** A plain text as the basic HTML: a paragraph per block of lines. */
export function plainToHtml(text: string): string {
  const escape = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
  return text
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => `<p>${escape(block).replace(/\n/g, '<br>')}</p>`)
    .join('');
}
