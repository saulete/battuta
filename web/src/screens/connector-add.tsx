import { useState } from 'preact/hooks';
import { t } from '../store.ts';
import { api } from '../api.ts';
import { showToast } from '../toast.ts';
import { Button, Field, Input, SegmentedControl } from '../design/primitives.tsx';
import { parseCommandLine } from '../connectors.ts';
import { connectorIdFrom } from '../../../src/shared/connector-id.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { KeyFields } from './connector-key-header.tsx';
import type { Act } from './connector-actions.ts';

/**
 * «Añadir por dirección u orden», with the development tools: a local command or an address. The
 * name is the person's, in their words («Odoo de pruebas»); the id its tools are called by is
 * derived from it and said under the field. A button that cannot add says what is missing, under the
 * field that has to change.
 */

type Access = 'none' | 'oauth' | 'key';

export function AddPane({ busy, act, onClose }: { busy: string | null; act: Act; onClose: () => void }) {
  const tr = t.value;
  const [tab, setTab] = useState<'command' | 'url'>('url');
  return (
    <section class="cn-pane" aria-labelledby="cn-add-title">
      <div class="cn-pane-head">
        <h2 id="cn-add-title" class="cn-subtitle">{tr('connectors.addOther')}</h2>
        <Button variant="ghost" size="sm" onClick={onClose}>{tr('connectors.importClose')}</Button>
      </div>
      <SegmentedControl
        label={tr('connectors.addOther')}
        size="sm"
        value={tab}
        options={[
          { value: 'url', label: tr('connectors.addUrl') },
          { value: 'command', label: tr('connectors.addCommand') },
        ]}
        onChange={setTab}
      />
      {tab === 'command' ? <CommandForm busy={busy} act={act} onClose={onClose} /> : <UrlForm busy={busy} act={act} onClose={onClose} />}
    </section>
  );
}

/** What its tools will be called, under the name: the id derived from it, never edited apart. */
function IdHint({ name }: { name: string }) {
  const tr = t.value;
  if (!name.trim()) return <>{tr('connectors.addWhyName')}</>;
  return <>{tr('connectors.addNameHint', { id: connectorIdFrom(name) })}</>;
}

export function CommandForm({ busy, act, onClose }: { busy: string | null; act: Act; onClose: () => void }) {
  const tr = t.value;
  const [name, setName] = useState('');
  const [line, setLine] = useState('');
  const command = parseCommandLine(line);
  const ok = !!name.trim() && command !== null;
  const add = async (): Promise<void> => {
    if (!command) return;
    const r = await act('add:command', () => api.connectors.add({ label: name.trim(), command }));
    if (!r.ok) return;
    const id = (r.result as { name?: string } | undefined)?.name;
    showToast(id ? tr('connectors.addedAs', { id }) : tr('connectors.added'));
    onClose();
  };
  return (
    <div class="cn-form">
      <Field label={tr('connectors.addName')} hint={<IdHint name={name} />}>
        <Input value={name} maxLength={80} autoComplete="off" spellcheck={false} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
      </Field>
      <Field label={tr('connectors.addCommandLabel')} hint={tr('connectors.addCommandHint')}>
        <Input class="mono" value={line} autoComplete="off" spellcheck={false} placeholder={tr('connectors.addCommandExample')} onInput={(e) => setLine((e.target as HTMLInputElement).value)} />
      </Field>
      <Button variant="primary" size="sm" disabled={busy !== null || !ok} onClick={() => void add()}>{tr('connectors.addAction')}</Button>
    </div>
  );
}

/** Why the address cannot be added, if it cannot: the one line under it, in the person's words. */
function urlWhy(url: string): Key | null {
  const s = url.trim();
  if (!s) return 'connectors.addWhyUrl';
  if (/\s/.test(s)) return 'connectors.addWhyUrlSpace';
  if (!/^https?:\/\/\S+$/.test(s)) return 'connectors.addWhyUrl';
  return null;
}

export function UrlForm({ busy, act, onClose }: { busy: string | null; act: Act; onClose: () => void }) {
  const tr = t.value;
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  // Not chosen: Battuta asks the server when it refuses, and an account found offers «Entrar».
  const [access, setAccess] = useState<Access | 'detect'>('detect');
  const [header, setHeader] = useState('Authorization');
  const [prefix, setPrefix] = useState('Bearer ');
  const [key, setKey] = useState('');
  const why = urlWhy(url);
  const ok = !!name.trim() && !why && (access !== 'key' || !!key.trim());
  const add = async (): Promise<void> => {
    const b = {
      label: name.trim(), url: url.trim(),
      ...(access === 'detect' ? {} : { auth: access }),
      ...(access === 'key' ? { key: { header: header.trim() || 'Authorization', prefix, value: key.trim() } } : {}),
    };
    const r = await act('add:url', () => api.connectors.add(b));
    if (!r.ok) return;
    const id = (r.result as { name?: string } | undefined)?.name;
    showToast(id ? tr('connectors.addedAs', { id }) : tr('connectors.added'));
    onClose();
  };
  const hints: Record<Access | 'detect', Key> = { detect: 'connectors.accessDetectHint', oauth: 'connectors.accessOauthHint', key: 'connectors.accessKeyHint', none: 'connectors.accessNoneHint' };
  return (
    <div class="cn-form">
      <Field label={tr('connectors.addName')} hint={<IdHint name={name} />}>
        <Input value={name} maxLength={80} autoComplete="off" spellcheck={false} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
      </Field>
      <Field label={tr('connectors.addUrlLabel')} hint={why ? tr(why) : tr('connectors.addUrlHint')}>
        <Input class="mono" type="url" value={url} autoComplete="off" spellcheck={false} placeholder="https://" onInput={(e) => setUrl((e.target as HTMLInputElement).value)} />
      </Field>
      <Field group label={tr('connectors.access')}>
        <SegmentedControl
          label={tr('connectors.access')}
          size="sm"
          value={access}
          options={[
            { value: 'detect', label: tr('connectors.accessDetect') },
            { value: 'oauth', label: tr('connectors.accessOauth') },
            { value: 'key', label: tr('connectors.accessKey') },
            { value: 'none', label: tr('connectors.accessNone') },
          ]}
          onChange={setAccess}
        />
      </Field>
      <p class="meta cn-hint">{tr(hints[access])}</p>
      {access === 'key' && (
        <KeyFields header={header} prefix={prefix} value={key} onHeader={setHeader} onPrefix={setPrefix} onValue={setKey} hint={key.trim() ? undefined : tr('connectors.addWhyKey')} />
      )}
      <Button variant="primary" size="sm" disabled={busy !== null || !ok} onClick={() => void add()}>{tr('connectors.addAction')}</Button>
    </div>
  );
}
