import { Button, Checkbox } from '../../design/primitives.tsx';
import { ago } from '../../format.ts';
import { appState, now, t } from '../../store.ts';

export interface MailToolbarProps {
  /** Every selectable row is chosen: the header's check is on. */
  allChosen: boolean;
  /** Some but not all: the header's check is mixed. */
  someChosen: boolean;
  selectableCount: number;
  selecting: boolean;
  checking: boolean;
  /** There is at least one account to check. */
  canCheck: boolean;
  /** There are rows to choose from: «Seleccionar» shows. */
  hasRows: boolean;
  updatedAt?: number;
  /** «Etiquetar» on the cursor row, when one is chosen and its account is one. */
  tagMenu?: preact.JSX.Element;
  onToggleAll: () => void;
  onCheckNow: () => void;
  onSelect: () => void;
}

/** The list's tools: the header check, «Comprobar», «Seleccionar» and when it last read. */
export function MailToolbar(props: MailToolbarProps): preact.JSX.Element {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const { allChosen, someChosen, selectableCount, selecting, checking, canCheck, hasRows, updatedAt } = props;
  return (
    <div class="bt-mail-tools">
      <div class="bt-mail-toolrow">
        <Checkbox
          class="bt-mail-all"
          checked={allChosen}
          indeterminate={someChosen}
          disabled={selectableCount === 0}
          aria-label={tr('mail.selectAllCheck')}
          onChange={props.onToggleAll}
        />
        <Button size="sm" variant="secondary" icon="history" class="bt-mail-check" ariaDisabled={checking || !canCheck} ariaBusy={checking} onClick={props.onCheckNow}>
          {checking ? tr('mail.checking') : tr('mail.checkNow')}
        </Button>
        {hasRows && !selecting ? (
          <Button size="sm" variant="ghost" class="bt-mail-select-start" onClick={props.onSelect}>{tr('mail.select')}</Button>
        ) : null}
        {props.tagMenu}
        {updatedAt ? <span class="bt-mail-updated ds-meta">{tr('mail.updated', { when: ago(lang, updatedAt, now.value) })}</span> : null}
      </div>
    </div>
  );
}
