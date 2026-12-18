import { useId } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import { DesignIcon } from './Icon.tsx';

export interface SheetProps {
  title?: ComponentChildren;
  subtitle?: ComponentChildren;
  actions?: ComponentChildren;
  elevated?: boolean;
  padded?: boolean;
  class?: string;
  /** Folds with its title: a button that says whether it is open and which body it shows. */
  fold?: { open: boolean; onToggle: () => void };
  /** An id to reach it (a link that scrolls to it, then gives it the focus). */
  id?: string;
  children?: ComponentChildren;
}

/** Elevated surface sheet/card container. */
export function Sheet({ title, subtitle, actions, elevated = true, padded = true, class: cls, fold, id, children }: SheetProps): VNode {
  const bodyId = useId();
  const classes = [
    'ds-sheet',
    elevated ? '' : 'ds-sheet--flat',
    padded ? '' : 'ds-sheet--unpadded',
    fold && !fold.open ? 'ds-sheet--folded' : '',
    cls ?? '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <section class={classes} id={id} tabIndex={id ? -1 : undefined}>
      {title || actions || subtitle ? (
        <header class="ds-sheet-head">
          <div>
            {title && fold ? (
              <h2 class="ds-sheet-title">
                <button type="button" class="ds-sheet-fold" aria-expanded={fold.open} aria-controls={bodyId} onClick={fold.onToggle}>
                  <DesignIcon name={fold.open ? 'chevron-down' : 'chevron-right'} size={14} />
                  {title}
                </button>
              </h2>
            ) : title ? (
              <h2 class="ds-sheet-title">{title}</h2>
            ) : null}
            {subtitle ? <div class="ds-meta">{subtitle}</div> : null}
          </div>
          {actions ? <div class="design-row-wrap">{actions}</div> : null}
        </header>
      ) : null}
      <div class="ds-sheet-body" id={bodyId} hidden={fold ? !fold.open : undefined}>
        {children}
      </div>
    </section>
  );
}

export interface PaperSheetProps {
  /** Extra class on the desk (the outer element), to size or scroll it. */
  class?: string;
  /** Sheet edge to edge, without shadow and with smaller margins (editors; phones get it from CSS). */
  flush?: boolean;
  children?: ComponentChildren;
}

/** A document on a sheet of paper: a centred sheet as wide as the reading column, on the desk. */
export function PaperSheet({ class: cls, flush = false, children }: PaperSheetProps): VNode {
  const classes = ['ds-desk', flush ? 'is-flush' : '', cls ?? ''].filter(Boolean).join(' ');
  return (
    <div class={classes}>
      <article class="ds-sheet">{children}</article>
    </div>
  );
}
