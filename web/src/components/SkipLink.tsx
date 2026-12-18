import { t } from '../store.ts';
import { Button } from '../design/primitives.tsx';

/**
 * «Saltar al contenido» (WCAG 2.4.1): the first stop of the keyboard, seen only while it has the
 * focus; it takes the focus past the rail to the screen. A button, not a `#main` link: the route
 * lives in the hash, and a link would change it.
 */
export function SkipLink() {
  const skip = () => (document.querySelector('main.bt-sheet-frame, main.main') as HTMLElement | null)?.focus();
  return <Button class="skip-link" type="button" onClick={skip}>{t.value('a11y.skipToContent')}</Button>;
}
