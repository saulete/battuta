import DOMPurify from 'dompurify';

let svgPurifier: ReturnType<typeof DOMPurify> | null = null;

/**
 * A brand's own logo (white label, `brand.logoSvg`) made safe to draw: SVG only, no style, script or
 * foreign content. The top bar shows it in place of Battuta's mark; the tab's icon draws it through
 * an image. '' outside a page.
 */
export function sanitizeBrandSvg(raw: string): string {
  if (typeof window === 'undefined') return '';
  svgPurifier ??= DOMPurify(window);
  return svgPurifier.sanitize(raw, {
    USE_PROFILES: { svg: true },
    FORBID_TAGS: ['style', 'script', 'foreignObject'],
    FORBID_ATTR: ['style'],
  });
}
