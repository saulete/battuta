import type { ComponentChildren, VNode } from 'preact';

export interface TreeProps {
  /** The rows. A nested `Tree` inside a `TreeItem` is one level more. */
  children: ComponentChildren;
  /** A level inside another: indented to the right of its parent, with the guide line and its tick. */
  nested?: boolean;
  /** The list's name, for a screen reader. */
  label?: string;
  class?: string;
}

/**
 * A list whose levels sit to the right of their parent, joined by a guide line with a tick at every
 * row: the shape «le responde» already had twice in Sesiones, now a piece any screen can use.
 */
export function Tree({ children, nested = false, label, class: cls }: TreeProps): VNode {
  return (
    <ul class={['ds-tree', nested ? 'ds-tree-kids' : '', cls ?? ''].filter(Boolean).join(' ')} {...(label ? { 'aria-label': label } : {})}>
      {children}
    </ul>
  );
}

export interface TreeItemProps {
  children: ComponentChildren;
  class?: string;
}

/** One row of a `Tree`; the row itself is whatever the screen puts inside (a `ListRow`, a link). */
export function TreeItem({ children, class: cls }: TreeItemProps): VNode {
  return <li class={['ds-tree-item', cls ?? ''].filter(Boolean).join(' ')}>{children}</li>;
}
