import type { ComponentChildren, VNode } from 'preact';
import { DesignIcon, type IconName } from './Icon.tsx';
import { Button } from './buttons.tsx';
import type { Tone } from './tone.ts';

export interface CanvasBarProps {
  /** What the bar starts with: the session's menu, a piece's title (`DetailHeader`, without its actions in two rows). */
  start?: ComponentChildren;
  /** Its tabs: a session's `WorkTabs`, a piece's `PageTabs` (Vista · Ejecuciones · Editar). */
  tabs?: ComponentChildren;
  /** Its closing side: a session's expand and ×, a piece's actions. */
  end?: ComponentChildren;
  /** Its accessible name: what canvas this bar is on top of. */
  label: string;
  /**
   * One row (the session's toolbar: start, tabs, end) or two (a piece's: the title with its actions
   * on top and the tabs underneath). In two rows the actions come before the tabs in the DOM, as on
   * screen, so the focus follows what the eye reads.
   */
  rows?: 'one' | 'two';
  class?: string;
}

/**
 * The bar on top of a canvas (a session's, a recipe's, a routine's): a container with three gaps —
 * start, tabs and end — on the surface, with the line under it. It draws nothing it is not given:
 * no title, no tabs, no buttons of its own. Without a title the three gaps share one row (the
 * session's toolbar); with `rows="two"` the tabs take a row of their own under the start and end.
 */
export function CanvasBar({ start, tabs, end, label, rows = 'one', class: cls }: CanvasBarProps): VNode {
  const two = rows === 'two';
  const gap = (name: string, content: ComponentChildren) => (content ? <div class={name}>{content}</div> : null);
  return (
    <div
      class={['ds-canvas-bar', two ? 'ds-canvas-bar--two' : '', cls ?? ''].filter(Boolean).join(' ')}
      role="group"
      aria-label={label}
      data-rows={two ? 'two' : 'one'}
      data-end={end ? 'yes' : 'none'}
      data-tip-side="bottom"
    >
      {gap('ds-canvas-bar-start', start)}
      {/* Two rows: the actions close the first row, before the tabs. */}
      {two ? gap('ds-canvas-bar-end', end) : null}
      {gap('ds-canvas-bar-tabs', tabs)}
      {two ? null : gap('ds-canvas-bar-end', end)}
    </div>
  );
}

export interface BannerBarProps {
  tone?: Tone;
  icon?: IconName;
  role?: 'status' | 'alert';
  action?: ComponentChildren;
  onDismiss?: () => void;
  dismissLabel?: string;
  class?: string;
  children?: ComponentChildren;
}

/** Full-width contextual notice or status bar. */
export function BannerBar({
  tone = 'neutral',
  icon = 'alert',
  role = 'status',
  action,
  onDismiss,
  dismissLabel,
  class: cls,
  children,
}: BannerBarProps): VNode {
  return (
    <div role={role} class={['ds-banner', tone !== 'neutral' ? `ds-banner--${tone}` : '', cls ?? ''].filter(Boolean).join(' ')}>
      <DesignIcon name={icon} size={16} />
      <div class="ds-banner-body">{children}</div>
      {action}
      {onDismiss ? <Button variant="ghost" size="sm" icon="close" ariaLabel={dismissLabel} onClick={onDismiss} /> : null}
    </div>
  );
}
