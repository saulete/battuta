import type { VNode } from 'preact';
import { appState, t } from '../store.ts';
import { Sheet } from './sheets.tsx';
import { StorySamples } from './DesignStorySamples.tsx';

/**
 * «Cronología, red y línea de vida» in #/design (docs/design/pieces.md, 3.10): TimelineChart,
 * NetworkChart and PeriodChart with made-up data, in the page's language.
 */
export function DesignStory(): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? (document.documentElement.lang || 'es');
  return (
    <Sheet title={tr('design.story.title')} subtitle={tr('design.story.sub')}>
      <StorySamples tr={tr} lang={lang} />
    </Sheet>
  );
}
