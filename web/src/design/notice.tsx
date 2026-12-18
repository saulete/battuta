import type { ComponentChildren, VNode } from 'preact';

export interface EmptyNoticeProps {
  /** The sentence: «Ningún otro documento.» */
  children: ComponentChildren;
  /** A Button variant="link" after the sentence. */
  action?: ComponentChildren;
  /**
   * Announce it when it answers an action (a filter that left nothing): it then carries
   * `role="status"`. An empty state that was already there when the screen opened leaves it off.
   */
  status?: boolean;
  class?: string;
}

/** One line inside a list or a sheet that says there is nothing here. */
export function EmptyNotice({ children, action, status = false, class: cls }: EmptyNoticeProps): VNode {
  return (
    <p class={['ds-empty-notice', cls ?? ''].filter(Boolean).join(' ')} role={status ? 'status' : undefined}>
      {children}
      {action ? <>{' '}<span class="ds-empty-notice-action">{action}</span></> : null}
    </p>
  );
}
