import type { ComponentChildren } from 'preact';

/**
 * A field's message after an attempt to create or save (spec 6, every builder type): it lives next
 * to the field and is tied to it by `fieldA11y`, so a reader hears the label, «not valid» and this
 * sentence once, when the focus goes to the first field that stops the save.
 */
export function FieldNote({ id, show, children }: { id: string; show: boolean; children: ComponentChildren }) {
  return show ? <p id={id} class="field-note error">{children}</p> : null;
}

/**
 * The attributes that tie a control to its note: `aria-invalid` while it stops the save and
 * `aria-describedby` to the note, merged with any description the field already had.
 */
export const fieldA11y = (noteId: string, bad: boolean, describedBy?: string) => ({
  'aria-invalid': bad || undefined,
  'aria-describedby': [describedBy, bad ? noteId : undefined].filter(Boolean).join(' ') || undefined,
});

/** The first field that says it stops the save takes the focus: its note is read with it. */
export const focusFirstInvalid = (root: ParentNode | null): void => {
  root?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid="true"]')?.focus();
};
