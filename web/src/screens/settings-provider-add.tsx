import { useState } from 'preact/hooks';
import type { ProviderView } from '../../../src/shared/api.ts';
import { api } from '../api.ts';
import { Button, Input } from '../design/primitives.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { allProviders, byHandPresets, loadModelSettings, presetList } from '../models.ts';
import { t } from '../store.ts';
import { showToast } from '../toast.ts';
import { namesOf, providerError, servedSorted } from './settings-provider-card.tsx';

type AddKind = 'claude' | 'openai';

/** Adds a provider and reads the list again; one that could not be added says why. */
function useAdd(): { busy: boolean; add: (b: Parameters<typeof api.addProvider>[0]) => Promise<ProviderView | null> } {
  const [busy, setBusy] = useState(false);
  const add = async (b: Parameters<typeof api.addProvider>[0]): Promise<ProviderView | null> => {
    setBusy(true);
    try {
      const v = await api.addProvider(b);
      await loadModelSettings();
      return v;
    } catch (e) {
      showToast(providerError((e as Error).message, b.name ?? b.preset));
      return null;
    } finally { setBusy(false); }
  };
  return { busy, add };
}

/** Ajustes › Asistente › Proveedores: the services ready to add, each with one press. */
export function ProviderAddSection() {
  const tr = t.value;
  const { busy, add } = useAdd();
  const added = new Set(allProviders.value.map((p) => p.id));
  return (
    <>
      <h3 class="label st-sub">{tr('settings.addProvider')}</h3>
      <div class="prov-add">
        {presetList.value.filter((x) => !added.has(x.id)).map((x) => (
          <Button key={x.id} type="button" disabled={busy} onClick={() => void add({ preset: x.id })}><DesignIcon name="plus" size={13} />{x.name}<span class="meta">{tr('settings.providerFor', { names: namesOf(servedSorted(x)) })}</span></Button>
        ))}
      </div>
    </>
  );
}

/**
 * Ajustes › Avanzado › Más de los proveedores: the two «Otro» forms. One added by hand asks for its name,
 * its address and its key. The name makes its id, so it can be added as many times as wanted with
 * another name.
 */
export function ProviderByHandSection() {
  const tr = t.value;
  const [open, setOpen] = useState<AddKind | null>(null);
  const { busy, add } = useAdd();
  // The server says which «Otro» kinds can be added now: the OpenAI-compatible one only with OpenCode on.
  const byHand = new Set(byHandPresets.value);
  if (!byHand.size) return null;
  const toggle = (kind: AddKind) => setOpen(open === kind ? null : kind);
  return (
    <>
      <h2 class="label st-sub">{tr('settings.addByHand')}</h2>
      <div class="prov-add">
        {byHand.has('custom') && (
          <Button type="button" disabled={busy} onClick={() => toggle('claude')}><DesignIcon name="plus" size={13} />{tr('settings.otherProvider')}</Button>
        )}
        {byHand.has('custom-openai') && (
          <Button type="button" disabled={busy} onClick={() => toggle('openai')}><DesignIcon name="plus" size={13} />{tr('settings.otherProviderOpenAi')}</Button>
        )}
      </div>
      {open && <CustomProviderForm key={open} kind={open} busy={busy} onAdd={async (b) => { const v = await add(b); if (v) setOpen(null); return v; }} />}
    </>
  );
}

/** The fields of «Otro compatible con Claude» and «Otro compatible con OpenAI»: one form, two presets. */
function CustomProviderForm({ kind, busy, onAdd }: { kind: AddKind; busy: boolean; onAdd: (b: Parameters<typeof api.addProvider>[0]) => Promise<ProviderView | null> }) {
  const tr = t.value;
  const openai = kind === 'openai';
  const [form, setForm] = useState({ name: '', url: '', key: '' });
  const sent = form.url.trim();
  const save = async () => {
    const b = { preset: openai ? 'custom-openai' : 'custom', name: form.name.trim(), baseUrl: sent, ...(form.key.trim() ? { key: form.key.trim() } : {}) };
    const v = await onAdd(b);
    if (v?.addedV1) showToast(tr('settings.providerUrlAddedV1'));
  };
  return (
    <div class="panel prov-card">
      <div class="prov-grid">
        <label class="k" for="new-name">{tr('settings.providerName')}</label>
        <Input id="new-name" value={form.name} onInput={(e) => setForm({ ...form, name: (e.target as HTMLInputElement).value })} />
        <label class="k" for="new-url">{tr('settings.providerUrl')}</label>
        <Input id="new-url" class="mono" placeholder={openai ? 'http://localhost:1234/v1' : 'https://'} aria-describedby={openai ? 'new-url-hint' : undefined} value={form.url} onInput={(e) => setForm({ ...form, url: (e.target as HTMLInputElement).value })} />
        {openai && <span id="new-url-hint" class="meta prov-full">{tr('settings.providerOpenAiUrlHint')}</span>}
        <label class="k" for="new-key">{tr(openai ? 'settings.providerKeyOptionalLabel' : 'settings.providerKey')}</label>
        <Input id="new-key" type="password" autoComplete="off" spellcheck={false} value={form.key} onInput={(e) => setForm({ ...form, key: (e.target as HTMLInputElement).value })} />
      </div>
      <div class="prov-actions">
        <Button variant="primary" type="button" disabled={busy || !form.name.trim() || !sent} onClick={() => void save()}>{tr('settings.addProvider')}</Button>
        <span class="meta">{tr('settings.providerKeyWhere')}</span>
      </div>
    </div>
  );
}
