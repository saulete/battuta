import { useState } from 'preact/hooks';
import { api } from '../api.ts';
import { appState, t } from '../store.ts';
import { Select } from '../design/primitives.tsx';
import { showToast } from '../toast.ts';
import { makeT, type Lang } from '../../../src/shared/i18n/t.ts';

/** Each language by its own name, marked with its language for screen readers. */
export const LANGS: readonly [Lang, string][] = [['es', 'Español'], ['en', 'English']];

/**
 * The language selector: on the first start, on «Prepara Battuta» and in Ajustes. It
 * shows the page's language (the chosen, detected or system one), saves the choice as this
 * person's and switches the page at once. `onSaved`: what the caller adds (Ajustes' notice).
 */
export function LanguagePicker({ id, class: cls, labelClass, selectClass, onSaved }: { id: string; class?: string; labelClass?: string; selectClass?: string; onSaved?: () => void }) {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  const now = appState.value?.lang ?? 'es';
  const change = async (to: Lang) => {
    if (to === now || busy) return;
    setBusy(true);
    try {
      await api.saveGeneral({ language: to });
      const s = appState.value;
      if (s) appState.value = { ...s, lang: to };
      onSaved?.();
    } catch {
      showToast(tr('files.failed', { detail: '' }));
    } finally { setBusy(false); }
  };
  return (
    <label class={cls ?? 'language-picker'} for={id}>
      {/* In both languages, so it is found whatever the page is in. */}
      <span class={labelClass}>{LANGS.map(([v], i) => <span key={v}>{i > 0 && ' · '}<span lang={v}>{makeT(v)('status.language')}</span></span>)}</span>
      <span class="language-select" style={{ width: 'auto' }}>
        <Select id={id} class={selectClass} value={now} aria-busy={busy} onChange={(e) => void change((e.target as HTMLSelectElement).value as Lang)}>
          {LANGS.map(([v, name]) => <option key={v} value={v} lang={v}>{name}</option>)}
        </Select>
      </span>
    </label>
  );
}
