import type { Key } from '../../../src/shared/i18n/t.ts';
import { Field, Input } from '../design/primitives.tsx';
import { t } from '../store.ts';

/** The four numbers of the mail limits as the form holds them, before they are checked. */
export interface MailLimitsDraft {
  accounts: string;
  folders: string;
  perFolder: string;
  bodyDays: string;
}

export const limitsDraftOf = (limits: { accounts: number; folders: number; perFolder: number; bodyDays: number }): MailLimitsDraft => ({
  accounts: String(limits.accounts),
  folders: String(limits.folders),
  perFolder: String(limits.perFolder),
  bodyDays: String(limits.bodyDays),
});

const whole = (text: string, min: number, max: number): number | null => {
  const n = Number(text);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

/** The numbers to save, or null when one is out of its range: the screen says which. */
export function mailLimitsOf(draft: MailLimitsDraft): { accounts: number; folders: number; perFolder: number; bodyDays: number } | null {
  const accounts = whole(draft.accounts, 1, 10_000);
  const folders = whole(draft.folders, 1, 1_000);
  const perFolder = whole(draft.perFolder, 1, 5_000);
  const bodyDays = whole(draft.bodyDays, 1, 365);
  return accounts === null || folders === null || perFolder === null || bodyDays === null
    ? null
    : { accounts, folders, perFolder, bodyDays };
}

/**
 * Ajustes › Correo › Topes: how many accounts one person may have and, for each one, how many
 * folders, how many messages per folder and how many days of a message's body Battuta keeps. What
 * is over a cap stays in the account, never in Battuta; a body over the days is asked for when the
 * message is opened.
 */
export function MailLimits({ draft, onChange, error }: {
  draft: MailLimitsDraft;
  onChange: (patch: Partial<MailLimitsDraft>) => void;
  error?: Key | null;
}): preact.JSX.Element {
  const tr = t.value;
  const number = (name: keyof MailLimitsDraft, label: Key, hint: Key, min: number, max: number): preact.JSX.Element => (
    <Field label={tr(label)}>
      <Input
        class="ds-num"
        type="number"
        required
        min={String(min)}
        max={String(max)}
        aria-invalid={error ? true : undefined}
        aria-describedby={[`mst-limits-${name}`, error ? 'mst-err-limits' : ''].filter(Boolean).join(' ')}
        value={draft[name]}
        onInput={(e) => onChange({ [name]: (e.target as HTMLInputElement).value })}
      />
      <span id={`mst-limits-${name}`} class="meta">{tr(hint)}</span>
    </Field>
  );
  return (
    <div class="panel mst-card">
      <h2 class="mst-title">{tr('settingsMail.limits')}</h2>
      <p class="meta">{tr('settingsMail.limitsHint')}</p>
      <div class="mst-grid">
        {number('accounts', 'settingsMail.limitAccounts', 'settingsMail.limitAccountsHint', 1, 10_000)}
        {number('folders', 'settingsMail.limitFolders', 'settingsMail.limitFoldersHint', 1, 1_000)}
        {number('perFolder', 'settingsMail.limitPerFolder', 'settingsMail.limitPerFolderHint', 1, 5_000)}
        {number('bodyDays', 'settingsMail.limitBodyDays', 'settingsMail.limitBodyDaysHint', 1, 365)}
      </div>
      {error ? <p id="mst-err-limits" class="error" role="alert">{tr(error)}</p> : null}
    </div>
  );
}
