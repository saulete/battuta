import { useId, useRef } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import { t } from '../store.ts';
import { useModalFocus } from '../focus-trap.ts';
import { IconButton } from './buttons.tsx';
import { useEscDismiss } from './dismiss.ts';

export interface DialogProps {
  /** Its name, read with `aria-labelledby`; with `headless`, a text (the palette's name). */
  title: ComponentChildren;
  /** The body. */
  children: ComponentChildren;
  /** The buttons, to the right; the primary one last. */
  actions?: ComponentChildren;
  /** Esc, the X and a click on the scrim. */
  onClose: () => void;
  /** A click on the scrim when it does something else: the caller decides whether to close. */
  onBackdropClick?: (e: MouseEvent) => void;
  /** No head, body or actions of its own: only the command palette, whose `title` is its text name. */
  headless?: boolean;
  /** `--s-dialog-w` (480) or `--s-dialog-wide` (640). */
  size?: 'normal' | 'wide';
  /**
   * `center` (default): a modal over its scrim, the focus kept inside. `dock`: a window fixed at the
   * bottom right, no scrim and no focus trap, so the screen under it stays usable; the caller moves
   * the focus in and back.
   */
  placement?: 'center' | 'dock';
  /** Buttons beside the X, at the head's right (a docked window's «–» and «⤢»). */
  headActions?: ComponentChildren;
  /** What Esc does when it is not a close (a docked window folds): the X still calls `onClose`. */
  onEscape?: () => void;
  /** `role="alertdialog"`: a question that has to be answered. */
  alert?: boolean;
  /** The X's name, from i18n; «Cerrar» by default. */
  closeLabel?: string;
  /** Where the focus starts: the title or an element; the first stop if absent. */
  initialFocus?: 'title' | (() => HTMLElement | null);
  /** The ids of the lines read after its name, when the body opens with them. */
  describedBy?: string;
  /** Where the focus goes when what opened it is gone; the screen if absent. */
  fallbackFocus?: () => HTMLElement | null;
  /** `false` when the dialog that opened it will put the focus somewhere itself (a folder browser). */
  restoreFocus?: boolean;
  class?: string;
}

/**
 * A question or a short form over the screen. It keeps the focus inside, closes with Esc, the X and
 * a click on the scrim, and gives the focus back to whatever opened it. With `placement="dock"` it is
 * a window at the bottom right instead: no scrim, no focus trap and no `aria-modal`, and Esc does
 * `onEscape` (the window folds) while the X closes it.
 */
export function Dialog({ title, children, actions, onClose, onBackdropClick, size = 'normal', placement = 'center', headActions, onEscape, alert = false, closeLabel, initialFocus, describedBy, fallbackFocus, restoreFocus = true, headless = false, class: cls }: DialogProps): VNode {
  const tr = t.value;
  const dock = placement === 'dock';
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  const titleEl = useRef<HTMLHeadingElement>(null);
  const start = initialFocus === 'title' ? () => titleEl.current : initialFocus;
  useModalFocus(box, { active: !dock, start, fallback: fallbackFocus, restore: restoreFocus });
  useEscDismiss(true, box, onEscape ?? onClose, { inside: dock });
  const classes = ['ds-dialog', size === 'wide' || dock ? 'ds-dialog--wide' : '', dock ? 'ds-dialog--dock' : '', cls ?? ''].filter(Boolean).join(' ');
  if (headless) {
    return (
      <div class="ds-dialog-back" onClick={onBackdropClick ?? onClose}>
        <div
          ref={box}
          class={classes}
          role={alert ? 'alertdialog' : 'dialog'}
          aria-modal="true"
          aria-label={typeof title === 'string' ? title : undefined}
          onClick={(e) => e.stopPropagation()}
        >
          {children}
        </div>
      </div>
    );
  }
  const head = (
    <header class="ds-dialog-head">
      <h2 id={titleId} ref={titleEl} tabIndex={initialFocus === 'title' ? -1 : undefined} class="ds-dialog-title">{title}</h2>
      {headActions ? <div class="ds-dialog-head-actions">{headActions}</div> : null}
      {alert ? null : <IconButton icon="close" size="sm" label={closeLabel ?? tr('common.close')} onClick={onClose} />}
    </header>
  );
  if (dock) {
    return (
      <div ref={box} class={classes} role="dialog" aria-labelledby={titleId} aria-describedby={describedBy}>
        {head}
        <div class="ds-dialog-body">{children}</div>
        {actions ? <div class="ds-dialog-actions">{actions}</div> : null}
      </div>
    );
  }
  return (
    <div class="ds-dialog-back" onClick={onBackdropClick ?? onClose}>
      <div
        ref={box}
        class={classes}
        role={alert ? 'alertdialog' : 'dialog'}
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={describedBy}
        onClick={(e) => e.stopPropagation()}
      >
        {head}
        <div class="ds-dialog-body">{children}</div>
        {actions ? <div class="ds-dialog-actions">{actions}</div> : null}
      </div>
    </div>
  );
}
