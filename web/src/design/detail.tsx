import type { ComponentChildren, VNode } from 'preact';

export interface DetailHeaderProps {
  title: ComponentChildren;
  /** Small, after the title: its kind, its project. */
  meta?: ComponentChildren;
  /** The detail's actions: the main one as a `Button`, the rest in one `ActionMenu`. */
  actions?: ComponentChildren;
}

/** The top of a detail: its name with small facts, and its actions at the right. */
export function DetailHeader({ title, meta, actions }: DetailHeaderProps): VNode {
  return (
    <header class="ds-detail-head">
      <div class="ds-detail-head-text">
        <h2 class="ds-detail-title">{title}</h2>
        {meta ? <div class="ds-detail-meta">{meta}</div> : null}
      </div>
      {actions ? <div class="ds-detail-actions">{actions}</div> : null}
    </header>
  );
}

export interface ReadingBodyProps {
  children?: ComponentChildren;
}

/** Rendered document text set for reading: the reading face, its size and line height, and the 72ch column. */
export function ReadingBody({ children }: ReadingBodyProps): VNode {
  return <div class="ds-reading">{children}</div>;
}
