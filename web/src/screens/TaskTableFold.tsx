import type { ComponentChildren, VNode } from 'preact';
import { DesignIcon } from '../design/Icon.tsx';

/**
 * A fold at the end of Tareas' table, shared by Hechas and Descartadas: its heading is the control,
 * it says how many it holds, and its content only exists while it is open.
 */
export function TaskTableFold({ id, title, count, open, class: foldClass, onToggle, children }: {
  id: string;
  title: string;
  /** Shown after the title; absent when the title already says how many. */
  count?: number;
  open: boolean;
  /** The table's own name for the fold (`tk-done-fold`, `tk-discarded`), which names its toggle. */
  class: string;
  onToggle: () => void;
  children: ComponentChildren;
}): VNode {
  return (
    <section class={`tk-fold ${foldClass}`} aria-labelledby={id}>
      <h2 id={id} class="tk-col-title">
        <button type="button" class={`tk-done-toggle ${foldClass}-toggle`} aria-expanded={open} aria-controls={`${id}-list`} onClick={onToggle}>
          <DesignIcon name={open ? 'chevron-down' : 'chevron-right'} size={16} />
          <span>{title}</span>{count === undefined ? null : (
            <>
              {' '}
              <span class="tk-count ds-tnum">{count}</span>
            </>
          )}
        </button>
      </h2>
      <div id={`${id}-list`} hidden={!open}>{open ? children : null}</div>
    </section>
  );
}
