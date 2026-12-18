import { createContext } from 'preact';
import type { ComponentChildren, JSX, VNode } from 'preact';
import { useContext, useId } from 'preact/hooks';
import { DesignIcon } from './Icon.tsx';

export interface FieldContextValue {
  id: string;
  describedBy?: string;
  invalid: boolean;
}

/** The id and the help/error a control reads when it is inside a Field. */
export const FieldContext = createContext<FieldContextValue | null>(null);

export interface FieldProps {
  /** Its name; always read by the screen reader. */
  label: ComponentChildren;
  /** The id of its control, when something else points at it. */
  id?: string;
  /** The name only for the screen reader (a search with an icon). */
  hideLabel?: boolean;
  /** A help line under the control. */
  hint?: ComponentChildren;
  /** It replaces the hint while there is an error; the control takes aria-invalid. */
  error?: ComponentChildren;
  /** Control and name in one row: the checkbox before the name, the switch at the end. */
  inline?: boolean;
  /** `row`: the name in a left column (Ajustes); `stack`, the default, above the control. */
  layout?: 'stack' | 'row';
  /** `false` for a row that shows a value, not a control: the name is text, without `for`. */
  labelFor?: boolean;
  /** A name for several controls: a fieldset with its legend, never a control of its own. */
  group?: boolean;
  class?: string;
  children: ComponentChildren;
}

/**
 * A field with its name, hint and error. Its id and its help/error id go to the control through
 * FieldContext, so the label and the description always point at the same element.
 */
export function Field({ label, id: idProp, hideLabel = false, hint, error, inline = false, layout = 'stack', labelFor = true, group = false, class: cls, children }: FieldProps): VNode {
  const generated = useId();
  const id = idProp ?? generated;
  const helpId = `${id}-help`;
  const describedBy = error || hint ? helpId : undefined;
  const context: FieldContextValue = { id, ...(describedBy ? { describedBy } : {}), invalid: !!error };
  const labelClass = ['ds-field-label', hideLabel ? 'sr-only' : ''].filter(Boolean).join(' ');
  if (group) {
    return (
      <fieldset
        class={['ds-field', 'ds-field--group', cls ?? ''].filter(Boolean).join(' ')}
        aria-describedby={describedBy}
        aria-invalid={error ? 'true' : undefined}
      >
        <legend class={labelClass}>{label}</legend>
        <div class="ds-field-group-body">{children}</div>
        {error ? <p key="error" id={helpId} role="alert" class="ds-field-help ds-field-help--error">{error}</p>
          : hint ? <p key="hint" id={helpId} class="ds-field-help">{hint}</p> : null}
      </fieldset>
    );
  }
  if (inline) {
    return (
      <div class={['ds-field', 'ds-field--inline', cls ?? ''].filter(Boolean).join(' ')}>
        <FieldContext.Provider value={context}>
          <label class="ds-field-row" for={id}>
            {children}
            <span class={labelClass}>{label}</span>
          </label>
          {error ? <span key="error" id={helpId} role="alert" class="ds-field-help ds-field-help--error">{error}</span>
            : hint ? <span key="hint" id={helpId} class="ds-field-help">{hint}</span> : null}
        </FieldContext.Provider>
      </div>
    );
  }
  if (layout === 'row') {
    return (
      <div class={['ds-field', 'ds-field--row', cls ?? ''].filter(Boolean).join(' ')}>
        <FieldContext.Provider value={context}>
          {labelFor ? <label class={labelClass} for={id}>{label}</label> : <span class={labelClass}>{label}</span>}
          <div class="ds-field-row-body">
            {children}
            {error ? <p key="error" id={helpId} role="alert" class="ds-field-help ds-field-help--error">{error}</p>
              : hint ? <p key="hint" id={helpId} class="ds-field-help">{hint}</p> : null}
          </div>
        </FieldContext.Provider>
      </div>
    );
  }
  return (
    <div class={['ds-field', cls ?? ''].filter(Boolean).join(' ')}>
      <FieldContext.Provider value={context}>
        {labelFor ? <label class={labelClass} for={id}>{label}</label> : <span class={labelClass}>{label}</span>}
        {children}
        {error ? <p key="error" id={helpId} role="alert" class="ds-field-help ds-field-help--error">{error}</p>
          : hint ? <p key="hint" id={helpId} class="ds-field-help">{hint}</p> : null}
      </FieldContext.Provider>
    </div>
  );
}

export type InputType = 'text' | 'email' | 'password' | 'number' | 'url' | 'search' | 'tel' | 'date' | 'time' | 'datetime-local' | 'month' | 'week';
export type InputProps = Omit<JSX.IntrinsicElements['input'], 'size' | 'role' | 'type'> & { size?: 'sm' | 'md'; type?: InputType; list?: string };

/** A one-line text control. */
export function Input({ size = 'md', type = 'text', id, 'aria-describedby': describedBy, 'aria-invalid': invalid, class: cls, ...rest }: InputProps): VNode {
  const context = useContext(FieldContext);
  const attrs = {
    ...rest,
    type,
    id: id ?? context?.id,
    'aria-describedby': describedBy ?? context?.describedBy,
    'aria-invalid': invalid ?? (context?.invalid ? 'true' : undefined),
    class: ['ds-input', size === 'sm' ? 'ds-input--sm' : '', cls ?? ''].filter(Boolean).join(' '),
  } as unknown as JSX.IntrinsicElements['input'];
  return <input {...attrs} />;
}

export type SelectProps = Omit<JSX.IntrinsicElements['select'], 'size' | 'role'> & { size?: 'sm' | 'md' };

/** A select with the design system's own arrow. */
export function Select({ size = 'md', id, 'aria-describedby': describedBy, 'aria-invalid': invalid, class: cls, children, ...rest }: SelectProps): VNode {
  const context = useContext(FieldContext);
  return (
    <span class="ds-select-wrap">
      <select
        {...rest}
        id={id ?? context?.id}
        aria-describedby={describedBy ?? context?.describedBy}
        aria-invalid={invalid ?? (context?.invalid ? 'true' : undefined)}
        class={['ds-select', size === 'sm' ? 'ds-select--sm' : '', cls ?? ''].filter(Boolean).join(' ')}
      >
        {children}
      </select>
      <DesignIcon name="chevron-down" size={14} class="ds-select-chev" />
    </span>
  );
}

export type TextAreaProps = Omit<JSX.IntrinsicElements['textarea'], 'size' | 'role'> & { size?: 'sm' | 'md' };

/** A text area: three lines at least, twelve at most. */
export function TextArea({ size = 'md', id, 'aria-describedby': describedBy, 'aria-invalid': invalid, class: cls, rows, ...rest }: TextAreaProps): VNode {
  const context = useContext(FieldContext);
  return (
    <textarea
      {...rest}
      rows={rows ?? 3}
      id={id ?? context?.id}
      aria-describedby={describedBy ?? context?.describedBy}
      aria-invalid={invalid ?? (context?.invalid ? 'true' : undefined)}
      class={['ds-textarea', size === 'sm' ? 'ds-textarea--sm' : '', cls ?? ''].filter(Boolean).join(' ')}
    />
  );
}
