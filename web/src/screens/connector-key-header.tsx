import { useState } from 'preact/hooks';
import { t } from '../store.ts';
import { api } from '../api.ts';
import { Button, Field, Input, SegmentedControl } from '../design/primitives.tsx';
import type { Key } from '../../../src/shared/i18n/t.ts';
import type { ConnectorView } from '../../../src/shared/connectors.ts';
import type { Act } from './connector-actions.ts';

/**
 * Where a key travels: its header and the prefix in front of it («Authorization: Bearer …»). The
 * prefix is the person's, not a guess: a service that asks for `Token …`, for nothing, or for a
 * header of its own sets it here. The value is typed again — the stored one cannot be read — and it
 * is never shown.
 */

/** The prefixes the screen offers as they are, and «Otro» for anything else. */
const PRESETS = ['Bearer ', 'Token ', ''] as const;
type Preset = typeof PRESETS[number] | 'other';

const presetOf = (prefix: string): Preset => (PRESETS.includes(prefix as typeof PRESETS[number]) ? prefix as Preset : 'other');
const labelOf = (p: Preset): Key => p === 'Bearer ' ? 'connectors.keyPrefixBearer' : p === 'Token ' ? 'connectors.keyPrefixToken' : p === '' ? 'connectors.keyPrefixNone' : 'connectors.keyPrefixOther';

/** A header and a prefix as the person reads them, with no value. */
export function keyWhereText(header: string, prefix: string): string {
  return t.value('connectors.keyWhere', { header, prefix: prefix.trim() || t.value('connectors.keyNoPrefix') });
}

export interface KeyFieldsProps {
  header: string;
  prefix: string;
  value: string;
  onHeader: (v: string) => void;
  onPrefix: (v: string) => void;
  onValue: (v: string) => void;
  /** The screen without development tools: the header and the prefix are technical and stay out. */
  plain?: boolean;
  /** What the key is for, under its field. */
  hint?: string;
}

/** The header, the prefix and the key, in that order, with the free prefix when «Otro» is chosen. */
export function KeyFields({ header, prefix, value, onHeader, onPrefix, onValue, plain = false, hint }: KeyFieldsProps) {
  const tr = t.value;
  const [choice, setChoice] = useState<Preset>(presetOf(prefix));
  const [other, setOther] = useState(presetOf(prefix) === 'other' ? prefix : '');
  // Until the person chooses a prefix, it follows the header: `Authorization` takes `Bearer `, any
  // other header goes without one. Chosen once by hand, the header no longer moves it.
  const [touched, setTouched] = useState(false);
  const choose = (next: Preset): void => {
    setTouched(true);
    setChoice(next);
    if (next !== 'other') onPrefix(next);
    else onPrefix(other);
  };
  const changeHeader = (v: string): void => {
    onHeader(v);
    if (touched) return;
    const next = v.trim().toLowerCase() === 'authorization' ? 'Bearer ' : '';
    setChoice(next);
    onPrefix(next);
  };
  return (
    <>
      {!plain && (
        <Field label={tr('connectors.keyHeaderName')}>
          <Input class="mono" value={header} autoComplete="off" spellcheck={false} onInput={(e) => changeHeader((e.target as HTMLInputElement).value)} />
        </Field>
      )}
      {!plain && (
        <Field group label={tr('connectors.keyPrefix')}>
          <SegmentedControl<Preset>
            label={tr('connectors.keyPrefix')}
            size="sm"
            value={choice}
            options={[...PRESETS.map((p) => ({ value: p, label: tr(labelOf(p)) })), { value: 'other', label: tr('connectors.keyPrefixOther') }]}
            onChange={choose}
          />
          {choice === 'other' && (
            <Field label={tr('connectors.keyPrefixOtherLabel')}>
              <Input
                class="mono"
                value={other}
                maxLength={100}
                autoComplete="off"
                spellcheck={false}
                onInput={(e) => { setTouched(true); const v = (e.target as HTMLInputElement).value.replace(/[\r\n]/g, ''); setOther(v); onPrefix(v); }}
              />
            </Field>
          )}
        </Field>
      )}
      <Field label={tr('connectors.keyValue')} hint={hint}>
        <Input class="cn-access-key" type="password" autoComplete="off" spellcheck={false} value={value} onInput={(e) => onValue((e.target as HTMLInputElement).value)} />
      </Field>
    </>
  );
}

/**
 * «Cambiar cabecera»: where the key of a connector that is already there goes. The value is asked
 * again, because the stored one cannot be read; its permissions and its projects stay for the same
 * address (the core keeps them).
 */
export function ChangeHeader({ c, busy, act, plain = false, onDone }: { c: ConnectorView; busy: string | null; act: Act; plain?: boolean; onDone: () => void }) {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const [header, setHeader] = useState(c.key?.header ?? 'Authorization');
  const [prefix, setPrefix] = useState(c.key?.prefix ?? 'Bearer ');
  const [value, setValue] = useState('');
  if (!open) {
    return (
      <div class="cn-key-where">
        <span>{keyWhereText(c.key?.header ?? 'Authorization', c.key?.prefix ?? '')}</span>
        <Button size="sm" disabled={busy !== null} onClick={() => setOpen(true)}>{tr('connectors.keyChangeHeader')}</Button>
      </div>
    );
  }
  const save = async (): Promise<void> => {
    const r = await act('key-header', () => api.connectors.edit(c.name, { auth: 'key', key: { header: header.trim() || 'Authorization', prefix, value: value.trim() } }), 'connectors.keyHeaderSaved');
    if (r.ok) { setValue(''); setOpen(false); onDone(); }
  };
  return (
    <div class="cn-form cn-key-header">
      <KeyFields header={header} prefix={prefix} value={value} onHeader={setHeader} onPrefix={setPrefix} onValue={setValue} plain={plain} hint={tr('connectors.keySameHeaderHint')} />
      <div class="cn-detail-actions">
        <Button variant="primary" size="sm" disabled={busy !== null || !value.trim()} onClick={() => void save()}>{tr('connectors.keySave')}</Button>
        <Button variant="ghost" size="sm" onClick={() => setOpen(false)}>{tr('connectors.editCancel')}</Button>
      </div>
    </div>
  );
}
