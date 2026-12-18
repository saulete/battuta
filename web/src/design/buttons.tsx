import { useId } from 'preact/hooks';
import type { ComponentChildren, Ref, VNode } from 'preact';
import { DesignIcon, type IconName } from './Icon.tsx';
import { showToast } from '../toast.ts';
import { TipText } from './tooltip.tsx';

export interface ButtonProps {
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'link' | 'on-dark';
  size?: 'sm' | 'md';
  icon?: IconName;
  iconRight?: IconName;
  active?: boolean;
  /** Its name may take two lines instead of one; for a long action in a narrow place. */
  wrap?: boolean;
  /** It asks the AI for something or opens the Asistente: the accent and the ✦ (the AI rule, AiIcon). */
  ai?: boolean;
  tip?: string;
  type?: 'button' | 'submit' | 'reset';
  /** The form it submits or resets when it lives outside it (the builder's footer). */
  form?: string;
  disabled?: boolean;
  /**
   * Off, and why (the menus' rule): it keeps the focus (aria-disabled), its reason is read with it
   * and shown in its tooltip, and pressed it says it instead of acting.
   */
  offReason?: string;
  /** Pressed while off: after saying why, this runs (the focus to what must be fixed, say). */
  onOff?: () => void;
  class?: string;
  id?: string;
  title?: string;
  ariaLabel?: string;
  ariaExpanded?: boolean;
  ariaControls?: string;
  ariaHaspopup?: 'menu' | 'dialog' | 'listbox' | 'true';
  ariaPressed?: boolean;
  ariaCurrent?: 'page' | 'step' | 'location' | 'date' | 'time' | 'true';
  ariaDescribedby?: string;
  /** Off but still focusable: the caller's guard decides what a press does. */
  ariaDisabled?: boolean;
  /** At work: the focus stays and the screen can say it is busy. */
  ariaBusy?: boolean;
  /** Its role, when it is not a plain button (a menu's link row). */
  role?: 'menuitem';
  /** The button itself, for a focus that goes back to it. */
  ref?: Ref<HTMLButtonElement>;
  /** Any aria-* or data-* attribute it does not name goes to the <button> as it comes. */
  [key: `aria-${string}`]: string | number | boolean | undefined;
  [key: `data-${string}`]: string | number | boolean | undefined;
  onClick?: (e: MouseEvent) => void;
  children?: ComponentChildren;
}

/** The hyphenated attributes the pieces do not name, passed as they come (aria-*, data-*). */
const hyphenAttrs = (props: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(props).filter(([name]) => name.startsWith('aria-') || name.startsWith('data-')));

/** Primary action, secondary, ghost or destructive button primitive. */
export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  iconRight,
  active,
  wrap = false,
  ai = false,
  tip,
  type = 'button',
  form,
  disabled,
  offReason,
  onOff,
  class: cls,
  id,
  title,
  ariaLabel,
  ariaExpanded,
  ariaControls,
  ariaHaspopup,
  ariaPressed,
  ariaCurrent,
  ariaDescribedby,
  ariaDisabled,
  ariaBusy,
  role,
  ref,
  onClick,
  children,
  ...rest
}: ButtonProps): VNode {
  if (offReason) tip = offReason;
  const extra = hyphenAttrs(rest as Record<string, unknown>);
  const classes = [
    'ds-btn',
    variant !== 'secondary' ? `ds-btn--${variant}` : '',
    size === 'sm' ? 'ds-btn--sm' : '',
    ai ? 'ds-btn--ai' : '',
    active ? 'is-active' : '',
    wrap ? 'ds-btn--wrap' : '',
    cls ?? '',
  ]
    .filter(Boolean)
    .join(' ');
  const iconSize = size === 'sm' ? 14 : 15;
  const tipId = useId();
  // A tooltip that says more than the name (a hint, a shortcut) is also its description, always
  // there for a screen reader, not only while the bubble shows.
  // An off button's reason is its description too, with words on it or not.
  const described = !!tip && (!!offReason || (!ariaDescribedby && !!ariaLabel && tip !== ariaLabel));
  const describedBy = [ariaDescribedby, described ? tipId : undefined].filter(Boolean).join(' ') || undefined;
  return (
    <>
      <button
        ref={ref}
        type={type}
        form={form}
        role={role}
        class={classes}
        id={id}
        disabled={disabled}
        title={title}
        data-tip={tip}
        aria-label={ariaLabel}
        aria-expanded={ariaExpanded}
        aria-controls={ariaControls}
        aria-haspopup={ariaHaspopup}
        aria-pressed={ariaPressed}
        aria-current={ariaCurrent}
        aria-disabled={offReason || ariaDisabled ? 'true' : undefined}
        aria-busy={ariaBusy ? 'true' : undefined}
        aria-describedby={describedBy}
        {...extra}
        onClick={(e) => {
          // Pressed while off, it says why (a phone has no tooltips to the touch), and does nothing else.
          if (offReason) {
            e.preventDefault();
            showToast(offReason);
            onOff?.();
            return;
          }
          onClick?.(e);
        }}
      >
        {ai ? (<AiIcon icon={icon} size={iconSize} />) : icon ? (<DesignIcon name={icon} size={iconSize} />) : null}
        {children}
        {iconRight ? <DesignIcon name={iconRight} size={iconSize} /> : null}
      </button>
      {described && tip ? <TipText id={tipId} text={tip} /> : null}
    </>
  );
}

export interface IconButtonProps {
  icon: IconName;
  /** Accessible name, also shown as the tooltip. */
  label: string;
  onClick: (e: MouseEvent) => void;
  /** 32 px by default; `sm` is the 24 px one beside a name (the old `xbtn`). */
  size?: 'sm' | 'md';
  disabled?: boolean;
  /** Set for a toggle (on or off); leave out for a plain action. */
  pressed?: boolean;
  /** Set when it opens and closes something below it (a form, a list). */
  expanded?: boolean;
  /** It asks the AI for something or opens the Asistente: the accent and the ✦ (the AI rule). */
  ai?: boolean;
  /** The tooltip when it says more than the name («Reducir · Esc para volver»); its name by default. */
  tip?: string;
  /** On a dark surface (a toast): its own ink, border and hover. */
  variant?: 'default' | 'on-dark';
  /** A keyboard shortcut it has, for assistive technology («Meta+Shift+F»). */
  ariaKeyshortcuts?: string;
  id?: string;
  /** A key pressed on it, when a card or a list around it also listens (`stopPropagation`). */
  onKeyDown?: (e: KeyboardEvent) => void;
  /** Set when it opens a menu or a dialog, for assistive technology. */
  ariaHaspopup?: 'menu' | 'dialog' | 'listbox' | 'true';
  /** The button itself, for a focus that goes back to it. */
  ref?: Ref<HTMLButtonElement>;
  /** Any aria-* or data-* attribute it does not name goes to the <button> as it comes. */
  [key: `aria-${string}`]: string | number | boolean | undefined;
  [key: `data-${string}`]: string | number | boolean | undefined;
  class?: string;
}

/** A 32 px button with only an icon (24 px in `sm`); its name lives in aria-label and in the tooltip. */
export function IconButton({ icon, label, onClick, size = 'md', disabled, pressed, expanded, ai = false, tip, variant = 'default', ariaKeyshortcuts, id, onKeyDown, ariaHaspopup, ref, class: cls, ...rest }: IconButtonProps): VNode {
  const tipId = useId();
  const extra = hyphenAttrs(rest as Record<string, unknown>);
  const described = !!tip && tip !== label;
  const iconSize = size === 'sm' ? 14 : 16;
  return (
    <>
      <button
        ref={ref}
        type="button"
        id={id}
        class={['ds-icon-btn', size === 'sm' ? 'ds-icon-btn--sm' : '', ai ? 'ds-icon-btn--ai' : '', variant === 'on-dark' ? 'ds-icon-btn--on-dark' : '', cls ?? ''].filter(Boolean).join(' ')}
        aria-label={label}
        data-tip={tip ?? label}
        aria-describedby={described ? tipId : undefined}
        aria-pressed={pressed}
        aria-expanded={expanded}
        aria-keyshortcuts={ariaKeyshortcuts}
        aria-haspopup={ariaHaspopup}
        disabled={disabled}
        {...extra}
        onKeyDown={onKeyDown}
        onClick={onClick}
      >
        {ai ? <AiIcon icon={icon} size={iconSize} /> : <DesignIcon name={icon} size={iconSize} />}
      </button>
      {described ? <TipText id={tipId} text={tip} /> : null}
    </>
  );
}

/**
 * The AI rule's mark: the action's own icon with a small ✦ at its corner (or the ✦ alone).
 * Everything that starts a session or asks the AI for something wears it, in the accent colour of
 * the style: «Nueva sesión» (its button and the «+»), «Crear», «Pedir un cambio», «Nueva receta /
 * rutina / skill», the Asistente.
 */
export function AiIcon({ icon, size = 15 }: { icon?: IconName; size?: number }): VNode {
  if (!icon || icon === 'sparkles') return <span class="ds-ai-icon" aria-hidden="true"><DesignIcon name="sparkles" size={size} /></span>;
  return (
    <span class="ds-ai-icon" aria-hidden="true">
      <DesignIcon name={icon} size={size} />
      <DesignIcon name="sparkles" size={Math.round(size * 0.6)} class="ds-ai-spark" />
    </span>
  );
}
