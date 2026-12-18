import { useId } from 'preact/hooks';
import type { ComponentChildren, VNode } from 'preact';
import { DesignIcon, type IconName } from './Icon.tsx';
import type { Tone } from './tone.ts';
import { PopoverMenu } from './menus.tsx';
import { TipText } from './tooltip.tsx';

const TONES: Record<string, Tone> = {
  ok: 'green', completed: 'green', bad: 'red', failed: 'red', attn: 'amber', accent: 'accent', running: 'accent',
};

/** The piece's tone for the old chip/state words, kept in one place while the sweep finishes. */
export const badgeTone = (old: string | undefined): Tone => TONES[old ?? ''] ?? 'neutral';

export interface StatusBadgeProps {
  tone?: Tone;
  dot?: boolean;
  pulse?: boolean;
  icon?: IconName;
  /** A title for the whole pill, when its words are short. */
  title?: string;
  /** Its role, when it reports a change (a trial's state). */
  role?: 'status' | 'alert';
  class?: string;
  children?: ComponentChildren;
}

/** Compact semantic status pill (supports fixed amber/green/red or brand accent/neutral). */
export function StatusBadge({ tone = 'neutral', dot, pulse, icon, title, role, class: cls, children }: StatusBadgeProps): VNode {
  return (
    <span class={['ds-badge', tone !== 'neutral' ? `ds-badge--${tone}` : '', cls ?? ''].filter(Boolean).join(' ')} title={title} role={role}>
      {dot ? <span class={`ds-badge-dot${pulse ? ' is-pulse' : ''}`} aria-hidden="true" /> : null}
      {icon ? <DesignIcon name={icon} size={12} /> : null}
      {children}
    </span>
  );
}

export interface PillToggleProps {
  tone?: Tone;
  dot?: boolean;
  pulse?: boolean;
  /** Whether what it opens shows (a list under it, or a floating menu: `haspopup`). */
  expanded: boolean;
  controls?: string;
  haspopup?: 'menu' | 'dialog';
  ariaLabel?: string;
  /** Its tooltip: the whole words of a pill that shows them short. */
  tip?: string;
  onClick: () => void;
  class?: string;
  children?: ComponentChildren;
}

/**
 * A status pill that opens what it sums up: «14 sin commit ▾», «2 esperan al acabar ▾». It looks
 * like a StatusBadge (same tones, same dot) with a caret, and is a button that says whether it is
 * open. It opens a list in place, or a floating panel inside a PillMenu.
 */
export function PillToggle({ tone = 'neutral', dot, pulse, expanded, controls, haspopup, ariaLabel, tip, onClick, class: cls, children }: PillToggleProps): VNode {
  return (
    <button
      type="button"
      class={['ds-badge', 'ds-pill-toggle', tone !== 'neutral' ? `ds-badge--${tone}` : '', cls ?? ''].filter(Boolean).join(' ')}
      aria-expanded={expanded}
      // Named only while it is there: a reference to a missing id says nothing.
      aria-controls={expanded ? controls : undefined}
      aria-haspopup={haspopup}
      aria-label={ariaLabel}
      data-tip={tip}
      onClick={onClick}
    >
      {dot ? <span class={`ds-badge-dot${pulse ? ' is-pulse' : ''}`} aria-hidden="true" /> : null}
      <span class="ds-pill-label">{children}</span>
      <DesignIcon name="chevron-down" size={11} class="ds-pill-caret" />
    </button>
  );
}

export interface PillMenuProps {
  /** The floating panel's name. */
  label: string;
  /** What the pill shows. */
  pill: ComponentChildren;
  /** The pill's own name, when its text alone does not say what it is («Versiones: 14 sin commit»). */
  ariaLabel?: string;
  /** The pill's tooltip (its whole words, when it shows them short). */
  tip?: string;
  tone?: Tone;
  dot?: boolean;
  open: boolean;
  onToggle: (open: boolean) => void;
  /** A menu of items, or a dialog that holds a note besides its actions. */
  role?: 'menu' | 'dialog';
  align?: 'left' | 'right';
  pillClass?: string;
  class?: string;
  children?: ComponentChildren;
}

/**
 * A status pill whose actions open in a floating panel (PillToggle on a PopoverMenu): «14 sin
 * commit ▾» in a session's header, with what can be done about it inside.
 */
export function PillMenu({ label, pill, ariaLabel, tip, tone, dot, open, onToggle, role = 'menu', align = 'right', pillClass, class: cls, children }: PillMenuProps): VNode {
  return (
    <PopoverMenu
      open={open}
      onClose={() => onToggle(false)}
      label={label}
      align={align}
      role={role}
      class={cls}
      trigger={
        <PillToggle tone={tone} dot={dot} expanded={open} haspopup={role} ariaLabel={ariaLabel} tip={tip} class={pillClass} onClick={() => onToggle(!open)}>
          {pill}
        </PillToggle>
      }
    >
      {children}
    </PopoverMenu>
  );
}

export interface TopbarIndicatorProps {
  icon?: IconName;
  /** Its words; parts of them may be marked to give way on a phone (the running pill keeps its number). */
  label?: ComponentChildren;
  count?: number;
  value?: string;
  kbd?: string;
  tone?: 'neutral' | 'surface' | 'accent';
  statusDot?: boolean;
  marker?: boolean;
  /** A limit drawing near: `warn` turns the indicator amber; `limit` keeps it amber and adds a «!». */
  level?: 'warn' | 'limit';
  active?: boolean;
  /** Its name; left out, its words name it (`label`, with `kbd` drawn only and given as `aria-keyshortcuts`). */
  ariaLabel?: string;
  /** The shortcut in ARIA's form («Meta+J»), when `kbd` draws one. */
  ariaKeyshortcuts?: string;
  tip?: string;
  ariaExpanded?: boolean;
  ariaHaspopup?: 'menu' | 'dialog';
  onClick?: () => void;
  class?: string;
}

/** One topbar indicator: same height, radius and type for the bell, running, assistant and account. */
export function TopbarIndicator({
  icon,
  label,
  count,
  value,
  kbd,
  tone = 'neutral',
  statusDot = false,
  marker = false,
  level,
  active = false,
  ariaLabel,
  ariaKeyshortcuts,
  tip,
  ariaExpanded,
  ariaHaspopup,
  onClick,
  class: cls,
}: TopbarIndicatorProps): VNode {
  const tipId = useId();
  const described = !!tip && tip !== ariaLabel;
  return (
    <>
    <button
      aria-describedby={described ? tipId : undefined}
      type="button"
      class={[
        'ds-topbar-indicator',
        tone === 'surface' ? 'ds-topbar-indicator--surface' : '',
        tone === 'accent' ? 'ds-topbar-indicator--accent' : '',
        !label && !value ? 'ds-topbar-indicator--icon' : '',
        level ? 'ds-topbar-indicator--warn' : '',
        active ? 'is-active' : '',
        cls ?? '',
      ]
        .filter(Boolean)
        .join(' ')}
      aria-label={ariaLabel}
      aria-keyshortcuts={ariaKeyshortcuts}
      aria-expanded={ariaExpanded}
      aria-haspopup={ariaHaspopup}
      data-tip={tip}
      onClick={onClick}
    >
      {statusDot ? <span class="ds-topbar-dot is-pulse" aria-hidden="true" /> : null}
      {icon ? <DesignIcon name={icon} size={14} /> : null}
      {marker ? <span class="ds-topbar-marker" aria-hidden="true" /> : null}
      {label ? <span>{label}</span> : null}
      {count !== undefined && count > 0 ? <span class="ds-topbar-count">{count}</span> : null}
      {value ? <span class="ds-topbar-value">{value}</span> : null}
      {/* The shortcut is drawn; the name says it once, after the words (`ariaLabel`). */}
      {kbd ? <span class="ds-topbar-value ds-mono" aria-hidden="true">{kbd}</span> : null}
      {level === 'limit' ? <span class="ds-topbar-count ds-topbar-count--alert" aria-hidden="true">!</span> : null}
    </button>
    {described ? <TipText id={tipId} text={tip} /> : null}
    </>
  );
}
