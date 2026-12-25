import { useEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import type { ProviderView } from '../../../src/shared/api.ts';
import { ASSISTANT_NAMES, type AssistantId } from '../../../src/shared/assistants.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { api } from '../api.ts';
import { askConfirm } from '../confirm.ts';
import { Button, Field, Input, StatusBadge } from '../design/primitives.tsx';
import { loadModelSettings, loadProviderModels, providerModels, servesOf } from '../models.ts';
import { providerVarName } from '../startup.ts';
import { appState, t } from '../store.ts';
import { showToast } from '../toast.ts';
import { errorsFor, fieldsOf } from '../builder/server-fields.ts';

const failed = () => showToast(t.value('files.failed', { detail: '' }));
const providerError = (code: string, name: string) => t.value(`providers.error.${code}` as Key, { name });

/** The server of an address, as typed; null while it is not one. */
const originOf = (url: string): string | null => { try { return new URL(url.trim()).origin; } catch { return null; } };

/**
 * One provider. `main`, in Asistente: its key (saved or not, never shown), Probar, Quitar. `more`, in
 * Avanzado: its address, models typed by hand and its fast model. Each part saves only what it shows.
 * A kept key belongs to its address, so changing the address shows the key's field too, to type it for
 * the new one.
 */
function ProviderCard({ p, part }: { p: ProviderView; part: 'main' | 'more' }) {
  const tr = t.value;
  const [key, setKey] = useState('');
  const [url, setUrl] = useState(p.baseUrl);
  const [fast, setFast] = useState(p.fastModel ?? '');
  const [manual, setManual] = useState(p.models.join(', '));
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  /** The last save took its key away (another server): the field stays until there is one. */
  const [lost, setLost] = useState(false);
  useEffect(() => { loadProviderModels(p.id); }, [p.id]);
  const models = providerModels.value[p.id]?.models ?? [];
  const more = part === 'more';
  const dirty = key.trim() !== '' || (more && (url !== p.baseUrl || fast !== (p.fastModel ?? '') || manual !== p.models.join(', ')));
  /** Editing a field takes its error away: it is about what was sent, not about what is typed now. */
  const clear = (field: string) => setErrors((prev) => {
    if (!prev[field]) return prev;
    const { [field]: _gone, ...rest } = prev;
    return rest;
  });
  const save = async () => {
    setBusy(true);
    setErrors({});
    try {
      const list = manual.split(',').map((m) => m.trim()).filter(Boolean);
      const saved = await api.editProvider(p.id, { ...(key.trim() ? { key: key.trim() } : {}), ...(more ? { ...(url !== p.baseUrl ? { baseUrl: url } : {}), fastModel: fast.trim() || null, models: list } : {}) });
      setKey('');
      const gone = !!p.keyHint && !saved.keyHint;
      setLost(gone);
      showToast(gone ? tr('settings.providerSavedNoKey', { name: p.name }) : saved.addedV1 ? tr('settings.providerUrlAddedV1') : tr('settings.providerSaved'));
      await loadModelSettings();
    } catch (e) {
      const got = errorsFor(fieldsOf(e), tr, more ? { key: 'key', baseUrl: 'url', fastModel: 'fast', models: 'models' } : { key: 'key' });
      if (Object.keys(got.byField).length) setErrors(got.byField);
      else if (got.general.length) showToast(got.general.join(' · '));
      else showToast(providerError((e as Error).message, p.name));
    } finally { setBusy(false); }
  };
  // «Probar», the same for every provider: the server checks what fits whom it serves. One at a
  // time: the button waits for its answer.
  const [testing, setTesting] = useState(false);
  // Read at the click itself: a second click before the page draws again finds it taken.
  const inFlight = useRef(false);
  const test = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setTesting(true);
    setResult(null);
    try {
      const r = await api.testProvider(p.id);
      setResult(r.ok ? { ok: true, text: tr(r.unverified ? 'settings.providerTestUnverified' : 'settings.providerTestOk') } : { ok: false, text: tr('settings.providerTestFail', { why: providerError(r.error, p.name) }) });
    } catch { setResult({ ok: false, text: tr('settings.providerTestFail', { why: providerError('unreachable', p.name) }) }); }
    finally { inFlight.current = false; setTesting(false); }
  };
  const remove = () => askConfirm({
    title: tr('settings.providerRemoveTitle', { name: p.name }), body: tr('settings.providerRemoveBody'), action: tr('settings.providerRemove'), danger: true,
    onYes: async () => { try { await api.removeProvider(p.id); await loadModelSettings(); } catch { failed(); } },
  });
  // A key from its variable wins over anything typed here: it is said, and no other is offered.
  const fromVariable = p.keySource === 'variable';
  const keyState = lost && !p.keyHint ? tr('settings.providerKeyNone') : !p.needsKey && !p.keyOptional ? tr('settings.providerKeyNotNeeded') : fromVariable ? tr('settings.providerKeyFromVariable') : p.keyHint ? tr('settings.providerKeySaved', { hint: p.keyHint }) : p.keyOptional ? tr('settings.providerKeyOptional') : tr('settings.providerKeyNone');
  // Its address and the fast model are Claude Code's (the Claude API); the one added by hand for
  // OpenCode has its own address and an optional key. «Probar» is for every provider.
  const claude = servesOf(p).includes('claude-code');
  const openai = !!p.keyOptional;
  const keyShown = p.needsKey || openai;
  // In «Avanzado» its key is there when it has to do with the address: another one, or none for this one.
  const keyWithUrl = url !== p.baseUrl || lost || (p.needsKey && !p.keyHint && !fromVariable && (claude || openai));
  // The saved key is never sent to another server: said before saving, with the field to type the new one.
  const keyWillGo = more && !!p.keyHint && !fromVariable && !key.trim() && originOf(url) !== originOf(p.baseUrl);
  // Whom it serves, always and by name; serving only assistants that are off, dimmed and said.
  const served = servedSorted(p);
  const allOff = served.every((a) => !assistantOn(a));
  return (
    <div class={`panel prov-card${allOff ? ' dim' : ''}`}>
      <div class="prov-head">
        <span class="prov-name">{p.name}</span>
        <StatusBadge class="mono">{p.id}/</StatusBadge>
        <span class="prov-serves">{served.map((a) => <StatusBadge key={a}>{ASSISTANT_NAMES[a as AssistantId] ?? a}</StatusBadge>)}</span>
        {p.flatRate && <span class="meta">{tr('settings.providerFlat')}</span>}
      </div>
      {more && !claude && !openai && <span class="meta">{tr('settings.providerOpencodeOnly')}</span>}
      {allOff && <span class="meta prov-off" role="note">{tr(served.length > 1 ? 'settings.providerServesOffMany' : 'settings.providerServesOff', { names: namesOf(served) })}</span>}
      <div class="prov-grid prov-fields">
        {more && (claude || openai) && (
          <>
            <Field layout="row" id={`url-${p.id}`} label={tr('settings.providerUrl')} error={errors.url}>
              <Input class="mono" value={url} onInput={(e) => { setUrl((e.target as HTMLInputElement).value); clear('url'); }} />
            </Field>
          </>
        )}
        {keyShown && (!more || keyWithUrl) && (
          <>
            <Field layout="row" id={`key-${p.id}`} labelFor={!fromVariable} label={tr('settings.providerKey')} error={errors.key}>
              <span class="st-inline">
                <StatusBadge tone={p.keyHint || fromVariable ? 'green' : 'amber'} icon="key">{keyState}</StatusBadge>
                {p.keyUrl && !fromVariable && <a class="ds-btn ds-btn--link" href={p.keyUrl} target="_blank" rel="noopener noreferrer">{tr('settings.providerGetKey')}</a>}
              </span>
              {fromVariable ? (
                <span class="meta" role="note">{tr('settings.providerKeyVariableNote', { name: providerVarName(p.id) })}</span>
              ) : (
                <>
                  <Input type="password" autoComplete="off" spellcheck={false} placeholder={p.keyHint ? tr('settings.providerKeyChange') : openai ? tr('settings.providerKeyOptional') : ''} value={key} onInput={(e) => { setKey((e.target as HTMLInputElement).value); clear('key'); }} />
                  {keyWillGo && <span class="prov-result bad" role="status">{tr('settings.providerKeyWillGo')}</span>}
                  <span class="meta">{tr('settings.providerKeyWhere')}</span>
                </>
              )}
            </Field>
          </>
        )}
        {more && <Field layout="row" id={`models-${p.id}`} label={tr('settings.providerModels')} error={errors.models}>
          <Input class="mono" value={manual} onInput={(e) => { setManual((e.target as HTMLInputElement).value); clear('models'); }} />
          <span class="meta">{tr('settings.providerModelsHint')}</span>
        </Field>}
        {more && claude && (
          <Field layout="row" id={`fast-${p.id}`} label={tr('settings.providerFast')} error={errors.fast}>
            <Input class="mono" list={`fast-list-${p.id}`} placeholder={tr('settings.providerFastSame')} value={fast} onInput={(e) => { setFast((e.target as HTMLInputElement).value); clear('fast'); }} />
            <datalist id={`fast-list-${p.id}`}>{models.map((m) => <option key={m.id} value={m.id} />)}</datalist>
            <span class="meta">{tr('settings.providerFastHint')}</span>
          </Field>
        )}
      </div>
      <div class="prov-actions">
        <Button variant="primary" type="button" disabled={!dirty || busy} onClick={() => void save()}>{tr('settings.providerSave')}</Button>
        <Button type="button" disabled={busy || testing} ariaBusy={testing} onClick={() => void test()}>{tr('settings.providerTest')}</Button>
        {result && <span class={`prov-result ${result.ok ? 'ok' : 'bad'}`} role="status">{result.text}</span>}
        {!more && <span class="spacer" />}
        {!more && <Button variant="ghost" class="danger-ghost" type="button" onClick={remove}>{tr('settings.providerRemove')}</Button>}
      </div>
    </div>
  );
}

/** OpenCode's program on its way, as its own view says: it counts as on for the order. */
const opencodeComing = signal(false);

/** Whether an assistant is on, as the server says: Claude Code forced counts as on. */
const assistantOn = (a: string): boolean => (a === 'claude-code' ? appState.value?.claudeCode?.on !== false : a === 'opencode' ? !!appState.value?.opencode?.on || opencodeComing.value : false);

/** Names in the page's language, joined as a list: «Claude Code y OpenCode». */
const namesOf = (ids: string[]): string => new Intl.ListFormat(appState.value?.lang ?? 'es', { type: 'conjunction' }).format(ids.map((a) => ASSISTANT_NAMES[a as AssistantId] ?? a));
/** Whom a provider serves, by name: no assistant first for being the usual one. */
const servedSorted = (p: { assistants?: string[] | undefined }): string[] => [...servesOf(p)].sort((a, b) => (ASSISTANT_NAMES[a as AssistantId] ?? a).localeCompare(ASSISTANT_NAMES[b as AssistantId] ?? b));


export { ProviderCard, opencodeComing, assistantOn, namesOf, servedSorted, providerError, failed };
