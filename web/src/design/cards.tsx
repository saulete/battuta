import type { ComponentChildren, VNode } from 'preact';
import { DesignIcon, type IconName } from './Icon.tsx';

export interface InlineAskCardProps {
  title: ComponentChildren;
  tone?: 'amber' | 'accent' | 'red' | 'neutral';
  icon?: IconName;
  meta?: ComponentChildren;
  actions?: ComponentChildren;
  class?: string;
  children?: ComponentChildren;
}

/** Inline attention card for permissions, questions, or action prompts inside a stream or detail pane. */
export function InlineAskCard({
  title,
  tone = 'amber',
  icon = 'alert',
  meta,
  actions,
  class: cls,
  children,
}: InlineAskCardProps): VNode {
  const classes = ['ds-ask', tone !== 'neutral' ? `ds-ask--${tone}` : '', cls ?? ''].filter(Boolean).join(' ');
  return (
    <div class={classes} role="region" aria-label={typeof title === 'string' ? title : undefined}>
      <div class="ds-ask-head">
        <DesignIcon name={icon} size={16} />
        <div class="ds-ask-title">{title}</div>
        {meta ? <span class="ds-meta ds-tnum">{meta}</span> : null}
      </div>
      {children ? <div class="ds-ask-body">{children}</div> : null}
      {actions ? <div class="ds-ask-actions">{actions}</div> : null}
    </div>
  );
}

export interface DeliverableCardProps {
  title: string;
  subtitle?: ComponentChildren;
  badge?: ComponentChildren;
  icon?: IconName;
  actions?: ComponentChildren;
  onOpen?: () => void;
  class?: string;
  children?: ComponentChildren;
}

/** Deliverable summary card with primary open action and optional inline preview or actions. */
export function DeliverableCard({
  title,
  subtitle,
  badge,
  icon = 'deliverables',
  actions,
  onOpen,
  class: cls,
  children,
}: DeliverableCardProps): VNode {
  const info = (
    <>
      <DesignIcon name={icon} size={18} />
      <span class="ds-deliv-info">
        <span class="ds-deliv-title">{title}</span>
        {subtitle ? <span class="ds-meta">{subtitle}</span> : null}
      </span>
    </>
  );
  return (
    <article class={['ds-deliv', cls ?? ''].filter(Boolean).join(' ')}>
      <div class="ds-deliv-head">
        {onOpen ? (
          <button type="button" class="ds-deliv-open" onClick={onOpen}>
            {info}
          </button>
        ) : (
          <div class="ds-deliv-open">{info}</div>
        )}
        {badge}
        {actions}
      </div>
      {children ? <div class="ds-ask-body">{children}</div> : null}
    </article>
  );
}
