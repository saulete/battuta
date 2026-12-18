import { useEffect, useRef, useState } from 'preact/hooks';
import type { CatalogEntry } from '../../../src/mcp/catalog.ts';
import { catalogKey, type Key } from '../../../src/shared/i18n/t.ts';
import { Button, Field, Input } from '../design/primitives.tsx';
import { t } from '../store.ts';
import { Chip } from './connectors-chip.tsx';

const howKey = (auth: CatalogEntry['auth']): Key => (auth === 'oauth' ? 'connectors.howOauth' : auth === 'key' ? 'connectors.howKey' : 'connectors.howNone');

/** One card of the catalogue: its fields and its foot, with «Añadir» or the way into the added one. */
export function CatalogCard({ entry, added, focus, busy, onAdd, onOpen }: {
  entry: CatalogEntry; added: boolean; focus: boolean; busy: string | null;
  onAdd: (values: Record<string, string>) => Promise<Record<string, string> | null>;
  onOpen: () => void;
}) {
  const tr = t.value;
  const [values, setValues] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const openRef = useRef<HTMLSpanElement>(null);
  useEffect(() => { if (focus) openRef.current?.querySelector('button')?.focus(); }, [focus]);
  const name = tr(catalogKey(entry.nameKey));
  // A key is for everyone, as entering with the account is: its field shows on every screen, and
  // its value goes to the secret store.
  const fields = added ? [] : entry.fields;
  const missing = fields.some((f) => f.required !== false && !(values[f.key] ?? '').trim());
  /** Editing a field takes its error away: it is about what was sent, not about what is typed now. */
  const clear = (field: string) => setErrors((prev) => {
    if (!prev[field]) return prev;
    const { [field]: _gone, ...rest } = prev;
    return rest;
  });
  const add = async () => {
    setErrors({});
    const got = await onAdd(values);
    if (got) setErrors(got);
  };
  return (
    <div class={`cn-cat${added ? ' is-added' : ''}`}>
      <div class="cn-cat-top">
        <span class="cn-logo" aria-hidden="true">{name.trim().slice(0, 1).toUpperCase() || '·'}</span>
        <h3 class="cn-cat-name">{name}</h3>
      </div>
      <p class="cn-cat-desc">{tr(catalogKey(entry.descriptionKey))}</p>
      {fields.map((f) => (
        <Field key={f.key} label={tr(catalogKey(f.labelKey))} error={errors[f.key]}><Input
            type={(f.secret ? 'password' : 'text') as 'password'}
            autoComplete="off"
            spellcheck={false}
            placeholder={f.kind === 'path' ? '/…' : ''}
            value={values[f.key] ?? ''}
            onInput={(e) => { setValues({ ...values, [f.key]: (e.target as HTMLInputElement).value }); clear(f.key); }}
          />
        </Field>
      ))}
      <div class="cn-cat-foot">
        <Chip tone={entry.auth === 'oauth' ? 'accent' : entry.auth === 'key' ? 'attn' : 'ok'}>{tr(howKey(entry.auth))}</Chip>
        {added ? (
          <span class="cn-cat-added" ref={openRef}>
            <span class="cn-cat-done">{tr('connectors.addedChip')}</span>
            <Button size="sm" ariaLabel={`${tr('connectors.openAction')}: ${name}`} onClick={onOpen}>{tr('connectors.openAction')}</Button>
          </span>
        ) : (
          <Button variant="primary" size="sm" ariaLabel={`${tr('connectors.addAction')}: ${name}`} disabled={busy !== null || missing} onClick={() => void add()}>
            {busy === `add:${entry.id}` ? tr('connectors.adding') : tr('connectors.addAction')}
          </Button>
        )}
      </div>
    </div>
  );
}
