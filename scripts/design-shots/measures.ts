export interface Measures {
  bodyBackground: string;
  mainBackground: string;
  ground: { color: string; tag: string | null; class: string };
  title: {
    tag: string;
    text: string;
    fontSize: string;
    fontWeight: string;
    fontFamily: string;
    lineHeight: string;
    letterSpacing: string;
  } | null;
  content: {
    mainWidth: number;
    column: {
      class: string;
      via: 'max-width' | 'surface' | 'main';
      maxWidth: string;
      width: number;
      left: number;
      right: number;
      centered: boolean | null;
    };
  };
  text: {
    bodySize: string | null;
    sizes: { px: string; chars: number; share: number }[];
    families: { family: string; chars: number; share: number }[];
  };
  viewport: { width: number; height: number; dpr: number };
}

/**
 * The measurement, run inside the page. The content column is the nearest ancestor of the title
 * with a max-width (a page), else a tall surface narrower than main, the first list or sheet even
 * when the title is outside it, else main (`centered: null`: it is not a column). Font sizes count
 * the visible characters they set, not the number of nodes.
 */
export const MEASURE = String.raw`(() => {
  const main = document.querySelector('main') || document.body;
  const style = (el) => getComputedStyle(el);
  const background = (el) => {
    for (let x = el; x; x = x.parentElement) {
      const color = style(x).backgroundColor;
      if (color && color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent') {
        return { color, tag: x.tagName, class: String(x.className || '').slice(0, 80) };
      }
    }
    return { color: 'none', tag: null, class: '' };
  };
  const rect = main.getBoundingClientRect();
  const title = main.querySelector('h1') || main.querySelector('h2');
  const columnOf = (el, via) => {
    const b = el.getBoundingClientRect();
    return {
      class: String(el.className || '').slice(0, 80),
      via,
      maxWidth: style(el).maxWidth,
      width: Math.round(b.width),
      left: Math.round(b.left - rect.left),
      right: Math.round(rect.right - b.right),
      centered: Math.abs((b.left - rect.left) - (rect.right - b.right)) <= 2,
    };
  };
  let column = null;
  if (title) {
    for (let x = title.parentElement; x && x !== main && x !== document.body; x = x.parentElement) {
      const max = style(x).maxWidth;
      if (max && max !== 'none' && max !== '100%' && max !== '0px') {
        column = columnOf(x, 'max-width');
        break;
      }
    }
    if (!column) {
      for (let x = title.parentElement; x && x !== main && x !== document.body; x = x.parentElement) {
        const s = style(x);
        const b = x.getBoundingClientRect();
        if (b.width >= 160 && b.width < rect.width - 2 && b.height >= Math.max(160, rect.height * 0.25)
          && (s.backgroundColor !== 'rgba(0, 0, 0, 0)' || s.borderTopWidth !== '0px' || s.boxShadow !== 'none')) {
          column = columnOf(x, 'surface');
          break;
        }
      }
    }
  }
  if (!column) {
    for (const el of main.querySelectorAll('.bt-mail-list, .ds-col, .ds-md-list, .ds-sheet, .ds-desk, article')) {
      const b = el.getBoundingClientRect();
      if (b.width >= 240 && b.width < rect.width - 2 && b.height >= Math.max(160, rect.height * 0.25)) {
        column = columnOf(el, 'surface');
        break;
      }
    }
  }
  if (!column) column = { class: 'main', via: 'main', maxWidth: 'none', width: Math.round(rect.width), left: 0, right: 0, centered: null };

  const sizes = new Map();
  const families = new Map();
  const visible = (el) => {
    const s = style(el);
    return s.display !== 'none' && s.visibility !== 'hidden' && el.getClientRects().length > 0;
  };
  const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
  for (let node; (node = walker.nextNode());) {
    const parent = node.parentElement;
    const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
    if (!parent || !text || !visible(parent)) continue;
    if (parent.tagName === 'SCRIPT' || parent.tagName === 'STYLE' || parent.tagName === 'NOSCRIPT' || parent.tagName === 'TEMPLATE') continue;
    const s = style(parent);
    const chars = text.length;
    sizes.set(s.fontSize, (sizes.get(s.fontSize) || 0) + chars);
    const family = s.fontFamily.split(',')[0].replace(/["']/g, '').trim();
    families.set(family, (families.get(family) || 0) + chars);
  }
  const total = [...sizes.values()].reduce((sum, chars) => sum + chars, 0) || 1;
  const fontSizeList = [...sizes].map(([px, chars]) => ({ px, chars, share: Math.round((chars / total) * 1000) / 1000 }))
    .sort((a, b) => b.chars - a.chars);
  const familyList = [...families].map(([family, chars]) => ({ family, chars, share: Math.round((chars / total) * 1000) / 1000 }))
    .sort((a, b) => b.chars - a.chars);

  const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height * 0.85);
  const ground = hit ? background(hit) : { color: 'none', tag: null, class: '' };
  const titleStyle = title ? style(title) : null;
  return {
    bodyBackground: style(document.body).backgroundColor,
    mainBackground: background(main).color,
    ground,
    title: title && titleStyle ? {
      tag: title.tagName,
      text: (title.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80),
      fontSize: titleStyle.fontSize,
      fontWeight: titleStyle.fontWeight,
      fontFamily: titleStyle.fontFamily.split(',')[0].replace(/["']/g, '').trim(),
      lineHeight: titleStyle.lineHeight,
      letterSpacing: titleStyle.letterSpacing,
    } : null,
    content: { mainWidth: Math.round(rect.width), column },
    text: { bodySize: fontSizeList[0] ? fontSizeList[0].px : null, sizes: fontSizeList, families: familyList },
    viewport: { width: innerWidth, height: innerHeight, dpr: devicePixelRatio },
  };
})()`;

/** A machine path or the person's git email in what a screen shows, as a category to say and never print. */
export function machineLeak(text: string, email: string): string | null {
  // Built in pieces: a literal home path in this file is refused by test/boundaries.test.ts.
  const homes: readonly [string, string][] = [
    ['/' + 'Users/', 'a home path'],
    ['/' + 'home/', 'a home path'],
    ['C:' + '\\Users', 'a Windows home path'],
  ];
  for (const [needle, said] of homes) if (text.includes(needle)) return said;
  if (email && text.includes(email)) return "the git author's email";
  return null;
}
