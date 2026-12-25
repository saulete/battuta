import type { ComponentChildren, VNode } from 'preact';
import { DesignIcon, type IconName } from './Icon.tsx';

/**
 * Two letters for a project, the same in the rail and everywhere else: the first letter of its
 * first two words («Acme Store» → «AS»), or its first two letters when it is one word («tienda» →
 * «ti»). They are a hint, never the identity: the full name stays beside them.
 */
export const projectInitials = (name: string): string => {
  const parts = name.trim().split(/[\s_-]+/).filter(Boolean);
  return (parts.length > 1 ? parts.map((p) => Array.from(p)[0] ?? '').join('') : Array.from(name.trim()).slice(0, 2).join('')).slice(0, 2);
};

export interface ProjectAvatarProps {
  name: string;
  space?: boolean;
  icon?: IconName;
  dot?: 'accent' | 'amber' | 'green' | 'red' | 'neutral' | null;
  /** `md`: the rail's size (28 px, a 14 px initial); lists and the project page keep the default. */
  size?: 'sm' | 'md';
  /** Letters other than the project's own two; the name's stay the rule everywhere. */
  initials?: string;
  class?: string;
}

/** A project's two letters in a rounded square; its activity dot sits inside the top-right corner. */
export function ProjectAvatar({ name, space = false, icon, dot = null, size = 'sm', initials, class: cls }: ProjectAvatarProps): VNode {
  const letters = icon ? '' : (initials ?? projectInitials(name)) || '·';
  const two = !icon && Array.from(letters).length > 1;
  return (
    <span class={['ds-project-avatar', size === 'md' ? 'ds-project-avatar--md' : '', two ? 'ds-project-avatar--initials' : '', space ? 'ds-project-avatar--space' : '', cls ?? ''].filter(Boolean).join(' ')} aria-hidden="true">
      {icon ? <DesignIcon name={icon} size={size === 'md' ? 16 : 13} /> : letters}
      {dot ? <span class={`ds-project-avatar-dot ds-project-avatar-dot--${dot}`} /> : null}
    </span>
  );
}

export interface TypeLabelProps {
  tone?: 'accent' | 'amber' | 'green' | 'red' | 'muted';
  children: ComponentChildren;
}

/** The kind of an inbox item, at the right: a word in its semantic colour, not another pill. */
export function TypeLabel({ tone = 'muted', children }: TypeLabelProps): VNode {
  return <span class={`ds-type-label ds-type-label--${tone}`}>{children}</span>;
}

export interface ListRowProps {
  selected?: boolean;
  unread?: boolean;
  leading?: ComponentChildren;
  title: ComponentChildren;
  /** A dot before the title, in its tone: a group or a tag, never the row's only meaning. */
  dot?: 'neutral' | 'accent' | 'amber' | 'green' | 'red';
  subtitle?: ComponentChildren;
  meta?: ComponentChildren;
  badge?: ComponentChildren;
  trailing?: ComponentChildren;
  onClick?: () => void;
  href?: string;
  ariaLabel?: string;
  /** A row that can be selected, as a check: pressed or not. */
  ariaPressed?: boolean;
  class?: string;
  /** Its key in Te toca's model, for the tests that count one card per key. */
  turnKey?: string;
  /**
   * `stack` (the default): the name over the subtitle. `line`: in one line from 900 px (name, then
   * the subtitle with its labels, then the time), and two lines below 900.
   */
  layout?: 'stack' | 'line';
  /** The whole name in up to two lines, for a narrow column whose names are long; its data goes below. */
  wrapTitle?: boolean;
  /**
   * The row's own control, outside the button (a `Checkbox` to choose the row): it stays a real
   * control, not a mark inside a button. With it, the row is a wrapper and the button holds the rest.
   */
  check?: ComponentChildren;
}

/** Flat, border-separated list row without nested card-inside-card chrome. */
export function ListRow({
  selected,
  unread,
  leading,
  title,
  dot,
  subtitle,
  meta,
  badge,
  trailing,
  onClick,
  href,
  ariaLabel,
  ariaPressed,
  class: cls,
  turnKey,
  layout = 'stack',
  wrapTitle = false,
  check,
}: ListRowProps): VNode {
  const classes = ['ds-row', layout === 'line' ? 'ds-row--line' : '', wrapTitle ? 'ds-row--wrap' : '', selected ? 'is-selected' : '', unread ? 'is-unread' : '', cls ?? ''].filter(Boolean).join(' ');
  const inner = (
    <>
      {layout === 'stack' ? leading : null}
      <span class="ds-row-main">
        <span class="ds-row-head">
          {/* Cut with «…» in one line: the whole name in its tooltip (the row's aria-label is left as given). */}
          {dot ? <span class={`ds-group-heading-dot ds-group-heading-dot--${dot}`} aria-hidden="true" /> : null}
          <span class="ds-row-title" title={typeof title === 'string' ? title : undefined}>{title}</span>
          {badge ? ' ' : null}{badge}
        </span>
        {/* The spaces between the parts are not drawn (flex boxes) but keep their words apart for whoever
            reads the text: a screen reader's name from content, and axe's label-in-name rule. */}
        {subtitle ? ' ' : null}{subtitle ? <span class="ds-row-sub">{subtitle}</span> : null}
      </span>
      {meta || trailing ? ' ' : null}
      {meta || trailing ? (
        <span class="ds-row-side">
          {meta ? <span class="ds-meta ds-tnum">{meta}</span> : null}
          {trailing}
        </span>
      ) : null}
    </>
  );
  const row = onClick ? (
    <button type="button" class={classes} data-turn-key={turnKey} aria-current={selected ? 'true' : undefined} aria-label={ariaLabel} aria-pressed={ariaPressed} onClick={onClick}>
      {inner}
    </button>
  ) : href ? (
    <a href={href} class={classes} data-turn-key={turnKey} aria-current={selected ? 'page' : undefined} aria-label={ariaLabel}>
      {inner}
    </a>
  ) : (
    <div class={classes} data-turn-key={turnKey} aria-label={ariaLabel}>{inner}</div>
  );
  // A real control of the row cannot live inside its button: the row keeps the words and the
  // button, and the control sits beside it, in the same line's wrapper.
  if (layout === 'line' && check) {
    return (
      <div class="ds-row-line">
        <span class="ds-row-check">{check}</span>
        {row}
      </div>
    );
  }
  return row;
}
