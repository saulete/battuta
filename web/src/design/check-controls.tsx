import type { JSX, VNode } from 'preact';
import { useContext, useEffect, useId, useRef } from 'preact/hooks';
import { showToast } from '../toast.ts';
import { DesignIcon } from './Icon.tsx';
import { FieldContext } from './fields.tsx';
import { TipText } from './tooltip.tsx';

export type CheckboxProps = Omit<JSX.IntrinsicElements['input'], 'type' | 'size' | 'role'> & {
  /** Neither checked nor empty: the dash of a parent with some children chosen. */
  indeterminate?: boolean;
};

/** A native checkbox with the design system's box and its check or dash. */
export function Checkbox({ indeterminate = false, id, 'aria-describedby': describedBy, 'aria-invalid': invalid, class: cls, ...rest }: CheckboxProps): VNode {
  const context = useContext(FieldContext);
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (box.current) box.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return (
    <span class="ds-checkbox-wrap">
      <input
        {...rest}
        ref={box}
        type="checkbox"
        id={id ?? context?.id}
        aria-describedby={describedBy ?? context?.describedBy}
        aria-invalid={invalid ?? (context?.invalid ? 'true' : undefined)}
        data-indeterminate={indeterminate ? 'true' : undefined}
        class={['ds-checkbox', cls ?? ''].filter(Boolean).join(' ')}
      />
      <span class="ds-checkbox-mark" aria-hidden="true">
        {indeterminate ? <span class="ds-checkbox-dash" /> : <DesignIcon name="check" size={12} />}
      </span>
    </span>
  );
}

export interface SwitchProps {
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  /** Off, and why: it keeps the focus, says why, and pressing it shows the reason. */
  offReason?: string;
  id?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false';
  'aria-label'?: string;
  'aria-labelledby'?: string;
  class?: string;
}

/** A button that is a switch: its state is aria-checked, never only its colour. */
export function Switch({ checked, onChange, disabled = false, offReason, id, 'aria-describedby': describedBy, 'aria-invalid': invalid, 'aria-label': ariaLabel, 'aria-labelledby': labelledBy, class: cls }: SwitchProps): VNode {
  const context = useContext(FieldContext);
  const tipId = useId();
  const off = !!offReason;
  const described = [describedBy ?? context?.describedBy, off ? tipId : undefined].filter(Boolean).join(' ') || undefined;
  const press = () => {
    if (off) { showToast(offReason); return; }
    onChange(!checked);
  };
  return (
    <>
      <button
        type="button"
        id={id ?? context?.id}
        role="switch"
        aria-checked={checked}
        aria-disabled={off || undefined}
        aria-invalid={invalid ?? (context?.invalid ? 'true' : undefined)}
        aria-describedby={described}
        aria-label={ariaLabel}
        aria-labelledby={labelledBy}
        data-tip={offReason}
        disabled={disabled}
        class={['ds-switch', cls ?? ''].filter(Boolean).join(' ')}
        onClick={press}
      >
        <span class="ds-switch-lane"><span class="ds-switch-knob" /></span>
      </button>
      {off ? <TipText id={tipId} text={offReason} /> : null}
    </>
  );
}
