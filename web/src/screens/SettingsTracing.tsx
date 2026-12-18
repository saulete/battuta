import { useEffect, useState } from 'preact/hooks';
import { api, ApiError } from '../api.ts';
import { appState, t } from '../store.ts';
import { showToast } from '../toast.ts';
import { Button, Field, IconButton, Input, Switch } from '../design/primitives.tsx';
import { TechDetail } from '../components/TechDetail.tsx';
import { dayTime } from '../routines.ts';
import { failed } from './settings-general.ts';
import type { TracingTest, TracingView } from '../../../src/shared/tracing.ts';
import { tracingEnabled } from './settings-sections.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';

/** A header as the form holds it: `hint` set when it is saved (its value is kept unless one is typed). */
interface Row { key: number; name: string; value: string; hint: string | null }

const ERRORS: Record<string, Key> = {
  'bad-address': 'settingsTracing.error.badAddress', 'no-address': 'settingsTracing.error.noAddress',
  'header-name': 'settingsTracing.error.headerName', 'header-repeated': 'settingsTracing.error.headerRepeated',
  'header-value': 'settingsTracing.error.headerValue', 'secrets-read-only': 'settingsTracing.error.secretsReadOnly',
  'secrets-failed': 'settingsTracing.error.secretsFailed',
};

let nextKey = 0;
const rowsOf = (v: TracingView): Row[] => v.headers.map((h) => ({ key: nextKey++, name: h.name, value: '', hint: h.hint }));

/**
 * Ajustes › Datos › Trazas (spec 6): send each turn as an OpenTelemetry trace to an address, with
 * optional headers (their values in the secret store, only their end shown) and, apart, the text of
 * the messages. The server's own setting: only whoever administers changes it; anyone else sees it
 * as it is. The switches save at once; the address and the headers with «Guardar» (and «Probar»).
 */
export function TracingSection() {
  const tr = t.value;
  const [v, setV] = useState<TracingView | null>(null);
  const [url, setUrl] = useState('');
  const [rows, setRows] = useState<Row[]>([]);
  const [error, setError] = useState<Key | null>(null);
  const [tested, setTested] = useState<TracingTest | null>(null);
  const [busy, setBusy] = useState(false);
  const take = (x: TracingView) => { setV(x); setUrl(x.url ?? ''); setRows(rowsOf(x)); tracingEnabled.value = x.on; };
  useEffect(() => { void api.tracing.view().then(take, () => {}); }, []);
  if (!v) return null;
  const admin = v.administers;

  const refused = (e: unknown) => {
    if (e instanceof ApiError && e.status === 403) { showToast(tr('settingsTracing.notAdmin')); return; }
    const known = e instanceof ApiError ? ERRORS[e.message] : undefined;
    if (known) setError(known); else failed();
  };
  const save = async (change: Parameters<typeof api.tracing.save>[0], said = true): Promise<boolean> => {
    setError(null);
    try { take(await api.tracing.save(change)); if (said) showToast(tr('status.saved')); return true; } catch (e) { refused(e); return false; }
  };
  const form = () => ({
    url: url.trim(),
    headers: rows.filter((r) => r.name.trim() || r.value).map((r) => ({ name: r.name.trim(), ...(r.value ? { value: r.value } : {}) })),
  });
  const changed = url.trim() !== (v.url ?? '') || rows.length !== v.headers.length || rows.some((r, i) => r.value || r.name !== v.headers[i]?.name);
  const test = async () => {
    setTested(null);
    if (changed && !(await save(form(), false))) return;
    setBusy(true);
    try { setTested(await api.tracing.test()); } catch (e) { refused(e); } finally { setBusy(false); }
  };
  const reason = (r: string): string => {
    if (r.startsWith('http-')) return tr('settingsTracing.reason.http', { status: r.slice(5) });
    const k: Record<string, Key> = { timeout: 'settingsTracing.reason.timeout', refused: 'settingsTracing.reason.refused', secrets: 'settingsTracing.reason.secrets', 'no-address': 'settingsTracing.reason.noAddress', 'bad-address': 'settingsTracing.reason.badAddress' };
    return tr(k[r] ?? 'settingsTracing.reason.network');
  };
  const when = (at: number) => dayTime(appState.value?.lang ?? 'es', at);
  const setRow = (key: number, change: Partial<Row>) => setRows(rows.map((r) => (r.key === key ? { ...r, ...change } : r)));
  const offReason = admin ? {} : { offReason: tr('settingsTracing.adminOnly') };
  // Headers from the environment (no secret store): seen, never changed here.
  const locked = !admin || v.secretsReadOnly;

  return (
    <section class="st-section" data-section="tracing">
      <span class="meta ds-meta">{tr('settingsTracing.lead')}</span>
      {!admin && <span class="meta ds-meta" data-admin-only>{tr('settingsTracing.adminOnly')}</span>}
      <div class="panel st-list">
        <div class="st-row md-row" data-setting="on">
          <span class="st-grow md-text">
            <span id="tracing-on" class="md-name">{tr('settingsTracing.on')}</span>
            <span id="tracing-on-hint" class="meta">{tr('settingsTracing.onHint')}</span>
          </span>
          <Switch checked={v.on} aria-labelledby="tracing-on" aria-describedby="tracing-on-hint" {...offReason} onChange={() => void save({ on: !v.on })} />
        </div>
        <div class="st-row md-row" data-setting="text">
          <span class="st-grow md-text">
            <span id="tracing-text" class="md-name">{tr('settingsTracing.text')}</span>
            <span id="tracing-text-hint" class="meta">{tr('settingsTracing.textHint')} <strong>{tr('settingsTracing.textWarning')}</strong></span>
          </span>
          <Switch checked={v.text} aria-labelledby="tracing-text" aria-describedby="tracing-text-hint" {...offReason} onChange={() => void save({ text: !v.text })} />
        </div>
      </div>
      <Field layout="row" label={tr('settingsTracing.url')} hint={tr('settingsTracing.urlHint')}>
        <Input type="url" value={url} disabled={!admin} placeholder={tr('settingsTracing.urlPlaceholder')} autocomplete="off" spellcheck={false} onInput={(e) => { setUrl((e.target as HTMLInputElement).value); setError(null); }} />
      </Field>
      <Field group label={tr('settingsTracing.headers')} hint={tr(v.secretsReadOnly ? 'settingsTracing.secretsReadOnly' : 'settingsTracing.headersHint')}>
        {rows.map((r, i) => (
          <div key={r.key} class="st-line" data-header={i + 1}>
            <Input class="st-grow" value={r.name} disabled={locked}aria-label={tr('settingsTracing.headerName', { n: i + 1 })} placeholder={tr('settingsTracing.headerPlaceholder')} autocomplete="off" spellcheck={false} onInput={(e) => setRow(r.key, { name: (e.target as HTMLInputElement).value })} />
            <Input class="st-grow" type="password" value={r.value} disabled={locked}aria-label={tr('settingsTracing.headerValue', { n: i + 1 })} placeholder={r.hint === null ? '' : tr('settingsTracing.headerKept', { hint: r.hint ? `····${r.hint}` : '····' })} autocomplete="new-password" onInput={(e) => setRow(r.key, { value: (e.target as HTMLInputElement).value })} />
            <IconButton icon="trash" label={tr('settingsTracing.removeHeader', { n: i + 1 })} disabled={locked} onClick={() => setRows(rows.filter((x) => x.key !== r.key))} />
          </div>
        ))}
        <div class="st-line">
          <Button type="button" variant="ghost" disabled={locked} onClick={() => setRows([...rows, { key: nextKey++, name: '', value: '', hint: null }])}>{tr('settingsTracing.addHeader')}</Button>
        </div>
        {v.secretsReadOnly && <TechDetail text={tr('settingsTracing.secretsReadOnlyDetail')} />}
      </Field>
      {error && <p class="error" role="alert">{tr(error)}</p>}
      <div class="st-line">
        <Button type="button" variant="primary" disabled={!admin || !changed} onClick={() => void save(form())}>{tr('settingsTracing.save')}</Button>
        <Button type="button" disabled={!admin || busy || !url.trim()} onClick={() => void test()}>{tr('settingsTracing.test')}</Button>
      </div>
      <p class="meta" role="status">
        {tested ? (tested.ok ? tr('settingsTracing.testOk') : tr('settingsTracing.testFailed', { reason: reason(tested.reason) }))
          : v.last ? (v.last.ok ? tr('settingsTracing.lastOk', { when: when(v.last.at) }) : tr('settingsTracing.lastFailed', { reason: reason(v.last.reason ?? 'network'), when: when(v.last.at) })) : ''}
      </p>
    </section>
  );
}
