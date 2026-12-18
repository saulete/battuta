import type { VNode } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { t } from '../store.ts';
import { Sheet } from './primitives.tsx';
import { DesignExisting } from './DesignExisting.tsx';

/*
 * The closed scale (docs/design/pieces.md, «La escala»), drawn in #/design: every font size, radius
 * and width a screen may use. Each value shown is read from the page where the sheet is drawn, in the
 * preview's skin and theme, so it cannot fall behind the tokens. A token is listed by name here,
 * which is also how the design brake (scripts/check-design.ts) knows it is shown.
 */

/** The six interface sizes, the two for reading (the second in the reading face), and a touch field's. */
const TEXT = [
  { name: '--s-text-label', lh: '--s-lh-ui' },
  { name: '--s-text-meta', lh: '--s-lh-ui' },
  { name: '--s-text-ui', lh: '--s-lh-ui' },
  { name: '--s-text-heading', lh: '--s-lh-title' },
  { name: '--s-text-col-title', lh: '--s-lh-title' },
  { name: '--s-text-page-title', lh: '--s-lh-title' },
  { name: '--s-text-doc', lh: '--s-lh-doc' },
  { name: '--s-text-reading', lh: '--s-lh-reading', face: '--s-font-reading' },
  { name: '--s-text-touch-field', lh: '--s-lh-ui' },
] as const;

/** The faces a skin chooses: the interface's, the reading one and the code one. */
const FACES = ['--brand-font-sans', '--brand-font-reading', '--brand-font-mono'] as const;

const RADII = ['--s-radius-sm', '--s-radius-md', '--s-radius-lg', '--s-radius-round'] as const;

const WIDTHS = ['--s-page-wide', '--s-page-narrow', '--s-page-aside', '--s-measure-doc', '--s-chat-measure', '--s-measure', '--s-dialog-wide', '--s-dialog-w', '--s-field-label-w', '--s-inbox-w', '--s-nav-col-w'] as const;

/** Margins and heights: spaces, said by name and value. */
const SPACES = ['--s-page-pad-top', '--s-page-pad-bottom', '--s-page-gap', '--s-desk-pad', '--s-control-sm', '--s-control-md', '--s-control-touch'] as const;

/** The tokens of the pieces, not of the closed scale, shown with the value they take here. */
const PIECE_TOKENS = [
  '--brand-peer', '--s-amber-border', '--s-avatar-size', '--s-avatar-size-md', '--s-code-ink',
  '--s-col-gap', '--s-col-pad', '--s-composer-foot-h', '--s-empty-icon', '--s-indicator-h',
  '--s-ink2', '--s-motion', '--s-muted', '--s-page-tab-gap', '--s-page-tab-pad-y', '--s-page-tab-underline',
  '--s-panel', '--s-paper', '--s-peer-border', '--s-rail-expanded', '--s-rail-folded',
  '--s-row-border', '--s-row-hover', '--s-row-selected', '--s-row-selected-bar', '--s-row-selected-bar-width',
  '--s-shadow-pop', '--s-shadow-sheet', '--s-sheet-gap', '--s-sheet-pad', '--s-sheet-pad-flush',
  '--s-sheet-shadow', '--s-topbar-h', '--s-turn-gap', '--s-z-expanded', '--s-z-float',
] as const;

/** The tokens of the pieces that are a colour: each gets its chip beside the name and value. */
const COLOR_TOKENS = new Set([
  '--brand-peer', '--s-amber-border', '--s-code-ink', '--s-ink2', '--s-muted',
  '--s-panel', '--s-paper', '--s-peer-border', '--s-row-border', '--s-row-hover',
  '--s-row-selected', '--s-row-selected-bar',
]);

type Read = 'fontSize' | 'lineHeight' | 'borderTopLeftRadius' | 'width';
const READS: [readonly string[], Read][] = [
  [TEXT.map((x) => x.name), 'fontSize'],
  [[...new Set(TEXT.map((x) => x.lh))], 'lineHeight'],
  [RADII, 'borderTopLeftRadius'],
  [[...WIDTHS, ...SPACES], 'width'],
];

/** A length as the page computes it: whole pixels when it is whole, two decimals at most. */
const px = (value: string) => {
  const n = parseFloat(value);
  return Number.isFinite(n) && value.endsWith('px') ? `${Math.round(n * 100) / 100}px` : value.trim();
};

/** Each token's value where `root` is drawn: a hidden probe takes the token and the page computes it. */
function readTokens(root: HTMLElement): Record<string, string> {
  const probe = document.createElement('span');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText = 'position:absolute;visibility:hidden;pointer-events:none;display:block;';
  root.append(probe);
  const out: Record<string, string> = {};
  for (const [names, prop] of READS) {
    for (const name of names) {
      probe.style.removeProperty('font-size');
      probe.style.removeProperty('line-height');
      probe.style.removeProperty('border-top-left-radius');
      probe.style.removeProperty('width');
      // A line height is a bare number: read the token itself rather than the pixels it makes.
      if (prop === 'lineHeight') { out[name] = getComputedStyle(probe).getPropertyValue(name).trim(); continue; }
      probe.style[prop] = `var(${name})`;
      out[name] = px(getComputedStyle(probe)[prop]);
    }
  }
  for (const name of PIECE_TOKENS) out[name] = getComputedStyle(probe).getPropertyValue(name).trim();
  probe.remove();
  return out;
}

export function DesignScale(): VNode {
  const tr = t.value;
  const root = useRef<HTMLDivElement>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  // Mounted again when the preview's skin or theme changes (its key), so it reads them again.
  useLayoutEffect(() => { if (root.current) setValues(readTokens(root.current)); }, []);
  const v = (name: string) => values[name] ?? '…';
  const scale = (
    <Sheet title={tr('design.scaleTitle')} subtitle={tr('design.scaleSub')}>
      <div ref={root} class="design-stack design-scale">
        <h3 class="design-scale-head">{tr('design.scaleText')}</h3>
        <ul class="design-scale-list">
          {TEXT.map((tok) => (
            <li key={tok.name} class="design-scale-text">
              <span style={{ fontSize: `var(${tok.name})`, lineHeight: `var(${tok.lh})`, fontFamily: 'face' in tok ? `var(${tok.face})` : undefined }}>{tr('design.scaleSample')}</span>
              <span class="design-scale-data ds-mono ds-meta">
                <code>{tok.name}</code><code>{v(tok.name)}</code><code>{`${tok.lh} ${v(tok.lh)}`}</code>
              </span>
            </li>
          ))}
        </ul>
        <ul class="design-scale-list">
          {FACES.map((face) => (
            <li key={face} class="design-scale-text">
              <span style={{ fontFamily: `var(${face})` }}>{tr('design.scaleSample')}</span>
              <span class="design-scale-data ds-mono ds-meta"><code>{face}</code></span>
            </li>
          ))}
        </ul>
        <h3 class="design-scale-head">{tr('design.scaleRadii')}</h3>
        <ul class="design-scale-radii">
          {RADII.map((name) => (
            <li key={name}>
              <span class="design-scale-box" style={{ borderRadius: `var(${name})` }} />
              <span class="design-scale-data ds-mono ds-meta"><code>{name}</code><code>{v(name)}</code></span>
            </li>
          ))}
        </ul>
        <h3 class="design-scale-head">{tr('design.scaleWidths')}</h3>
        <ul class="design-scale-list">
          {WIDTHS.map((name) => (
            <li key={name}>
              <span class="design-scale-bar" style={{ width: `min(100%, var(${name}))` }} />
              <span class="design-scale-data ds-mono ds-meta"><code>{name}</code><code>{v(name)}</code></span>
            </li>
          ))}
        </ul>
        <ul class="design-scale-spaces">
          {SPACES.map((name) => (
            <li key={name} class="design-scale-data ds-mono ds-meta"><code>{name}</code><code>{v(name)}</code></li>
          ))}
        </ul>
        <h3 class="design-scale-head">{tr('design.scaleTokens')}</h3>
        <ul class="design-scale-spaces">
          {PIECE_TOKENS.map((name) => (
            <li key={name} class="design-scale-data ds-mono ds-meta">
              {COLOR_TOKENS.has(name) ? <span class="design-scale-color" style={{ background: `var(${name})` }} aria-hidden="true" /> : null}
              <code>{name}</code><code>{v(name)}</code>
            </li>
          ))}
        </ul>
        <div class="design-scale-swatches">
          <span class="design-scale-field-box" aria-hidden="true" />
          <span class="design-scale-data ds-mono ds-meta"><code>{'--s-field-border'}</code><code>{tr('design.scaleField')}</code></span>
          <span class="design-scale-scrim" aria-hidden="true"><span class="design-scale-dialog" /></span>
          <span class="design-scale-data ds-mono ds-meta"><code>{'--s-scrim'}</code><code>{'--s-shadow-dialog'}</code><code>{tr('design.scaleDialog')}</code></span>
        </div>
      </div>
    </Sheet>
  );
  return (
    <>
      {scale}
      <DesignExisting />
    </>
  );
}
