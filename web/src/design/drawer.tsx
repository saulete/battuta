import { useId, useRef } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import { Button } from './buttons.tsx';
import { useEscDismiss } from './dismiss.ts';
import { useModalFocus } from '../focus-trap.ts';

export interface OverlayDrawerProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: ComponentChildren;
  closeLabel?: string;
  width?: number;
  side?: 'right' | 'left';
  class?: string;
  children?: ComponentChildren;
}

/** Accessible overlay drawer with modal focus trap, backdrop dismiss, and Esc handling. */
export function OverlayDrawer({
  open,
  onClose,
  title,
  subtitle,
  closeLabel,
  width = 320,
  side = 'right',
  class: cls,
  children,
}: OverlayDrawerProps): VNode | null {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);

  useModalFocus(panelRef, { active: open });
  useEscDismiss(open, panelRef, onClose);

  if (!open) return null;
  return (
    <div class={['ds-backdrop', side === 'left' ? 'ds-backdrop--left' : ''].filter(Boolean).join(' ')} onClick={onClose}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        style={{ width: `${width}px` }}
        class={['ds-drawer', cls ?? ''].filter(Boolean).join(' ')}
        onClick={(e) => e.stopPropagation()}
      >
        <header class="ds-drawer-head">
          <div>
            <h2 id={titleId} class="ds-drawer-title">{title}</h2>
            {subtitle ? <div class="ds-meta">{subtitle}</div> : null}
          </div>
          <Button variant="ghost" size="sm" icon="close" ariaLabel={closeLabel ?? title} onClick={onClose} />
        </header>
        <div class="ds-drawer-body">{children}</div>
      </div>
    </div>
  );
}
