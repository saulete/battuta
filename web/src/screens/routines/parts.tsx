import { useId, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import { t, appState } from '../../store.ts';
import { DesignIcon } from '../../design/Icon.tsx';
import { Button } from '../../design/primitives.tsx';
import type { Key } from '../../../../src/shared/i18n/t.ts';

/** The page's language, for the dates and times of the detail. */
export const lang = () => appState.value?.lang ?? 'es';

/** The detail's facts, as the mockup's grid: label on the left, the words on the right. */
export function Facts({ rows }: { rows: readonly (readonly [Key, ComponentChildren])[] }) {
  const tr = t.value;
  return (
    <dl class="rt-facts">
      {rows.map(([k, v]) => <div key={k} class="rt-fact"><dt class="meta">{tr(k)}</dt><dd>{v}</dd></div>)}
    </dl>
  );
}

/** «Eliminar…» asks in place, with what it does (the mockup's red box), and then offers Deshacer. */
export function ConfirmBox({ text, action, onYes, onNo }: { text: string; action: string; onYes: () => void; onNo: () => void }) {
  const tr = t.value;
  // The question is the box's name: a screen reader says it when the box appears.
  const id = useId();
  return (
    <div class="rt-confirm" role="alertdialog" aria-labelledby={id}>
      <span id={id}>{text}</span>
      <div class="actions"><Button size="sm" onClick={onNo}>{tr('routines.cancel')}</Button><Button variant="danger" size="sm" onClick={onYes}>{action}</Button></div>
    </div>
  );
}

/**
 * How a routine is made (spec 6): there is no «Nueva rutina»; it is born talking to the
 * session that did the work. The main content when there are none; a line that unfolds otherwise.
 */
export function HowTo({ folded }: { folded?: boolean }) {
  const tr = t.value;
  const [open, setOpen] = useState(!folded);
  const body = (
    <p class="rt-how-text">
      {tr('routines.howLead')} <span class="rt-how-key" aria-hidden="true"><DesignIcon name="automate" size={13} /></span> <strong>{tr('session.automateMenu')}</strong>{' '}
      {tr('routines.howOr')} {tr('routines.howEnd')}
    </p>
  );
  if (!folded) return <div class="panel rt-how">{body}</div>;
  return (
    <div class="rt-how-line">
      <Button variant="link" class="rt-how-toggle" type="button" ariaExpanded={open} onClick={() => setOpen(!open)}>
        <DesignIcon name={open ? 'chevron-down' : 'chevron-right'} size={14} />{tr('routines.howTitle')}
      </Button>
      {open && <div class="panel rt-how">{body}</div>}
    </div>
  );
}
