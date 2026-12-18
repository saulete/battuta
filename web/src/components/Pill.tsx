import { useEffect, useId, useRef } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { ASSISTANT_NAMES, type AssistantId } from '../../../src/shared/assistants.ts';
import { useMenuKeys } from '../menu-keys.ts';
import { t } from '../store.ts';
import { DesignIcon, type IconName } from '../design/Icon.tsx';

/**
 * Which assistant runs it: the same pill in «Nueva sesión», Recetas and a routine's card.
 * Shown only where OpenCode is on; the caller resets the model when the assistant changes.
 */
export function AssistantPill({ value, onPick, open, onToggle, labelId, disabled = false }: { value: AssistantId; onPick: (a: AssistantId) => void; open: boolean; onToggle: (open: boolean) => void; labelId?: string; disabled?: boolean }) {
  return (
    <Pill label={ASSISTANT_NAMES[value]} icon="sparkles" open={open} onToggle={onToggle} disabled={disabled} {...(labelId ? { labelId } : {})}>
      {(['claude-code', 'opencode'] as const).map((a) => (
        <button key={a} type="button" role="menuitemradio" aria-checked={value === a} class="menu-item" onClick={() => onPick(a)}>
          <span class="grow">{ASSISTANT_NAMES[a]}</span>{value === a && <DesignIcon name="check" size={13} />}
        </button>
      ))}
    </Pill>
  );
}

/** A rounded button with a menu under it (the mockup's «pastillas»). Esc or a click outside closes it. */
export function Pill({ label, icon, open, onToggle, cls, title, children, disabled, labelId, menuCls, name, what }: {
  label: ComponentChildren; icon?: IconName; open: boolean; onToggle: (open: boolean) => void; cls?: string; title?: string; children?: ComponentChildren; disabled?: boolean; labelId?: string; menuCls?: string;
  /** Its accessible name when the label alone does not say what it changes («Modelo: opus»). */
  name?: string;
  /** What it changes («Modelo»), said before its value to a screen reader; a `title` alone may not be said. */
  what?: string;
}) {
  const ownId = useId();
  const buttonId = labelId ?? `pill-${ownId}`;
  const ref = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useMenuKeys(menu, open && !!children, () => onToggle(false));
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onToggle(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopImmediatePropagation(); onToggle(false); } };
    document.addEventListener('mousedown', away);
    window.addEventListener('keydown', esc, true);
    return () => { document.removeEventListener('mousedown', away); window.removeEventListener('keydown', esc, true); };
  }, [open]);
  return (
    <div class="pill-wrap" ref={ref}>
      {what && !name && <span id={`${buttonId}-what`} hidden>{what}</span>}
      <button type="button" id={what && !name ? buttonId : labelId} class={`pill${cls ? ` ${cls}` : ''}`} aria-haspopup={children ? (menuCls?.split(' ').includes('model-menu') ? 'dialog' : 'menu') : undefined} aria-expanded={children ? open : undefined} aria-label={name} aria-labelledby={what && !name ? `${buttonId}-what ${buttonId}` : undefined} title={title} disabled={disabled} onClick={() => onToggle(!open)}>
        {icon && <DesignIcon name={icon} size={13} />}
        {label}
        {children && <DesignIcon name="chevron-down" size={14} />}
      </button>
      {/* The model's menu holds other controls too (search, stars, effort): a dialog with its name; its list is a group of items. */}
      {open && children && (menuCls?.split(' ').includes('model-menu')
        ? <div ref={menu} class={`menu pill-menu ${menuCls}`} role="dialog" aria-label={t.value('modelMenu.title')}>{children}</div>
        : <div ref={menu} class={`menu pill-menu${menuCls ? ` ${menuCls}` : ''}`} role="menu">{children}</div>)}
    </div>
  );
}
