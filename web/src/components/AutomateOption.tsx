import { useId } from 'preact/hooks';
import { DesignIcon, type IconName } from '../design/Icon.tsx';

/**
 * One option of «Automatizar» (spec 6, piece 2): the menu's row, with its icon, its name, its line
 * under it and, when it spends, the cost in the same line. The box's menu and the empty tab use it.
 * A reader hears the name, then the line and the cost as its description.
 */
export function AutomateOption({ icon, name, line, cost, disabled, busy, title, onClick, role }: {
  icon: IconName; name: string; line: string; cost?: string; disabled?: boolean; busy?: boolean; title?: string; onClick: () => void;
  /** Inside a menu (the box's «Automatizar ▾»): a menu item, so the menu's keys and a reader treat it as one. */
  role?: 'menuitem';
}) {
  const id = useId();
  return (
    <button type="button" role={role} class="menu-item automate-option" disabled={disabled} title={title} aria-label={name} aria-describedby={`${id}-line`} aria-busy={busy || undefined} onClick={onClick}>
      <DesignIcon name={icon} size={15} class="group-mark" />
      <span class="automate-option-text">
        <span class="automate-option-name">{name}</span>
        <span class="meta" id={`${id}-line`}>{line}{cost && <> · <span class="automate-cost">{cost}</span></>}</span>
      </span>
    </button>
  );
}
