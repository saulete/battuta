import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { t } from '../store.ts';
import { api } from '../api.ts';
import { askConfirm } from '../confirm.ts';
import { Button, Field, Input, SegmentedControl, Select, Switch } from '../design/primitives.tsx';
import { Chip } from './connectors-chip.tsx';
import type { Act } from './connector-actions.ts';
import { commandLine, connectorName, connectorTrouble, connectorWhat, coverageText, enclosureWhy, parseCommandLine, signInWhy, scopeText, troubleAction, troubleText } from '../connectors.ts';
import type { ConnectorEdit, ConnectorToolView, ConnectorView, ConnectorsView } from '../../../src/shared/connectors.ts';
import { catalogKey, type Key } from '../../../src/shared/i18n/t.ts';
import { TechDetail } from '../components/TechDetail.tsx';
import { KeyFields, ChangeHeader } from './connector-key-header.tsx';
import { ToolRules, alwaysSummary } from './connector-rules.tsx';
import { MarkAll, MarkButton, MarkChip } from './connector-read-mark.tsx';
import { toolLine } from './connector-tool-line.ts';
import { removeConnector } from './connector-remove.tsx';

/**
 * One connector's detail in Ajustes › Conectores: what it needs, its mode and tools (with the
 * «Permitir siempre» rules that answer each one), its account and keys, «Encerrada», where it is on,
 * and «Quitar conector». No value of a key is ever shown.
 */

interface SignIn { (): Promise<void> }

const sourceLabel = (c: ConnectorView): Key =>
  c.source === 'catalog' ? 'connectors.sourceCatalog' : c.source === 'project' ? 'connectors.sourceProject' : 'connectors.sourceAdded';

/** A catalogue field's name, or an imported value's, without ever showing the value. */
function keyLabel(field: string, view: ConnectorsView, c: ConnectorView): string {
  const tr = t.value;
  if (field.startsWith('env:')) return tr('connectors.keyEnv', { name: field.slice(4) });
  if (field.startsWith('header:')) return tr('connectors.keyHeader', { name: field.slice(7) });
  const entry = c.catalog ? view.catalog.find((e) => e.id === c.catalog) : undefined;
  const f = entry?.fields.find((x) => x.key === field);
  return f ? tr(catalogKey(f.labelKey)) : field;
}

export function Detail({ c, view, plain, busy, act, onBack, link, onSignIn }: { c: ConnectorView; view: ConnectorsView; plain: boolean; busy: string | null; act: Act; onBack: () => void; link: string | null; onSignIn: SignIn }) {
  const tr = t.value;
  const [editing, setEditing] = useState(false);
  // Opening a connector moves the focus to its title: a reader of the screen hears where it is (and
  // one added from the catalogue lands here, by its «Entrar»).
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { titleRef.current?.focus(); }, []);
  const title = connectorName(c, view);
  const catalogue = c.catalog ? view.catalog.find((e) => e.id === c.catalog) : undefined;
  const keys = c.keys ?? [];
  const canSignIn = c.auth === 'oauth' && c.canSignIn !== false;
  const enclosed = c.enclosed && view.enclosure.available;
  const trouble = connectorTrouble(c);
  const way = trouble ? troubleAction(trouble, !plain) : null;
  // A remote the person added (not the catalogue's) chooses how it enters; the catalogue's says it.
  const ownAccess = c.kind === 'remote' && c.source === 'added';
  const focusKey = () => {
    const input = document.querySelector<HTMLInputElement>('.cn-detail input.cn-key-input, .cn-detail input.cn-access-key');
    input?.focus();
  };

  const update = () => askConfirm({
    title: tr('connectors.updateTitle', { name: title, version: c.update?.version ?? '' }),
    body: tr('connectors.updateBody'),
    action: tr('connectors.updateAction'),
    onYes: () => void act('update', () => api.connectors.update(c.name), 'connectors.updated'),
  });
  const probe = () => void act('probe', () => api.connectors.probe(c.name), 'connectors.probeOk');

  return (
    <section class="cn-detail" aria-labelledby="cn-detail-title">
      <div class="cn-detail-head">
        <div class="cn-detail-title-wrap">
          <span class="cn-logo" aria-hidden="true">{title.trim().slice(0, 1).toUpperCase() || '·'}</span>
          <h2 id="cn-detail-title" class="cn-detail-title" tabIndex={-1} ref={titleRef}>{title}</h2>
        </div>
        <Button variant="ghost" size="sm" onClick={onBack}>{tr('connectors.back')}</Button>
      </div>
      <div class="cn-tags">
        <Chip>{tr(sourceLabel(c))}</Chip>
        {c.version && <Chip>{tr('connectors.version')} {c.version}</Chip>}
        {c.running && <Chip tone="accent">{tr('connectors.running')}</Chip>}
        {c.needsSignIn && <Chip tone="attn">{tr('connectors.needsSignIn')}</Chip>}
        {trouble && <Chip tone={trouble === 'needs-sign-in' || trouble === 'needs-key' ? 'attn' : 'bad'}>{troubleText(trouble).title}</Chip>}
        {c.update && <Chip tone="accent">{tr('connectors.updateChip', { version: c.update.version })}</Chip>}
      </div>

      {c.needsSignIn && (
        <div class="cn-banner" role="status">
          <div>
            <strong>{tr('connectors.needsSignIn')}</strong>
            <p class="meta">{tr('connectors.needsSignInBody')}</p>
          </div>
          {canSignIn && <Button variant="primary" size="sm" disabled={busy !== null} onClick={() => void onSignIn()}>{tr('connectors.signInAction')}</Button>}
        </div>
      )}
      {trouble && (
        <div class="cn-banner cn-trouble" role="status">
          <div>
            <strong>{troubleText(trouble).title}</strong>
            <p class="meta">{troubleText(trouble).body}</p>
            {c.problem?.detail && <TechDetail text={c.problem.detail} />}
          </div>
          <div class="cn-banner-actions">
            {way === 'sign-in' && canSignIn && <Button variant="primary" size="sm" disabled={busy !== null} onClick={() => void onSignIn()}>{tr('connectors.signInAction')}</Button>}
            {way === 'key' && <Button variant="primary" size="sm" disabled={busy !== null} onClick={focusKey}>{tr('connectors.putKey')}</Button>}
            {way === 'edit' && <Button variant="primary" size="sm" disabled={busy !== null} onClick={() => setEditing(true)}>{tr(c.kind === 'local' ? 'connectors.checkCommand' : 'connectors.checkAddress')}</Button>}
            <Button size="sm" disabled={busy !== null} onClick={probe}>{busy === 'probe' ? tr('connectors.probing') : tr('connectors.retry')}</Button>
          </div>
        </div>
      )}
      {editing && <EditForm c={c} title={title} plain={plain} busy={busy} act={act} onDone={() => setEditing(false)} />}
      {link && !c.signedIn && <p class="meta"><a href={link} target="_blank" rel="noreferrer">{tr('connectors.signInLink')}</a></p>}
      {c.update && (
        <div class="cn-banner" role="status">
          <div>
            <strong>{tr('connectors.updateChip', { version: c.update.version })}</strong>
            <p class="meta">{tr('connectors.updateBody')}</p>
          </div>
          <Button size="sm" disabled={busy !== null} onClick={update}>{tr('connectors.updateAction')}</Button>
        </div>
      )}

      <dl class="cn-facts">
        {!plain && c.command && (
          <>
            <dt>{tr('connectors.addCommandLabel')}</dt>
            <dd><code class="cn-code">{commandLine(c.command)}</code></dd>
          </>
        )}
        {!plain && c.url && (
          <>
            <dt>{tr('connectors.addUrlLabel')}</dt>
            <dd><code class="cn-code">{c.url}</code></dd>
          </>
        )}
        {c.version && (
          <>
            <dt>{tr('connectors.version')}</dt>
            <dd>{c.version}{catalogue?.version && catalogue.version !== c.version ? ` · ${tr('connectors.updateChip', { version: catalogue.version })}` : ''}</dd>
          </>
        )}
        {catalogue?.source && (
          <>
            <dt>{tr('connectors.source')}</dt>
            <dd><a href={catalogue.source} target="_blank" rel="noreferrer">{new URL(catalogue.source).hostname}</a></dd>
          </>
        )}
        <dt>{tr('connectors.mode')}</dt>
        <dd>
          <SegmentedControl
            label={tr('connectors.mode')}
            size="sm"
            value={c.mode}
            options={[
              { value: 'ask', label: tr('connectors.modeAsk') },
              { value: 'all', label: tr('connectors.modeAll') },
              { value: 'choose', label: tr('connectors.modeChoose') },
            ]}
            onChange={(mode) => void act('mode', () => api.connectors.mode(c.name, mode))}
          />
          <p class="meta cn-hint">{tr('connectors.modeHint')}</p>
        </dd>

        {c.kind === 'local' && c.source !== 'project' && (
          <>
            <dt>{tr('connectors.enclosed')}</dt>
            <dd>
              <div class="cn-switch-line">
                <Switch
                  checked={enclosed}
                  aria-label={tr('connectors.enclosed')}
                  disabled={busy !== null || !view.enclosure.available}
                  onChange={() => void act('enclosed', () => api.connectors.enclosed(c.name, !enclosed, c.enclosedNetwork))}
                />
                <span>{enclosed ? tr('connectors.enclosed') : tr('connectors.notEnclosed')}</span>
                {enclosed && (
                  <>
                    <Switch
                      checked={c.enclosedNetwork}
                      aria-label={tr('connectors.network')}
                      disabled={busy !== null}
                      onChange={() => void act('network', () => api.connectors.enclosed(c.name, true, !c.enclosedNetwork))}
                    />
                    <span>{tr('connectors.network')}</span>
                  </>
                )}
              </div>
              {view.enclosure.available ? (
                <p class="meta cn-hint">{tr('connectors.coverage.intro')} <strong>{coverageText(view)}</strong>.</p>
              ) : (
                <p class="meta cn-hint">{tr('connectors.coverage.notHere', { why: enclosureWhy(view) })}</p>
              )}
              {view.enclosure.available && <p class="meta cn-hint">{tr('connectors.enclosedHint')}</p>}
              {enclosed && <p class="meta cn-hint">{tr('connectors.networkHint')}</p>}
            </dd>
          </>
        )}
        {c.source === 'project' && (
          <>
            <dt>{tr('connectors.enclosed')}</dt>
            <dd class="meta">{tr('connectors.projectEnclosure')}</dd>
          </>
        )}

        <dt>{tr(ownAccess ? 'connectors.access' : 'connectors.account')}</dt>
        <dd>
          {ownAccess && <AccessChoice c={c} busy={busy} act={act} plain={plain} wantsKey={trouble === 'needs-key' && c.auth !== 'key'} />}
          {ownAccess && c.auth !== 'oauth' ? null : c.auth === 'none' ? <span class="meta">{tr('connectors.accountNone')}</span> : c.auth === 'key' ? (
            <span class="meta">{tr('connectors.keyHint')}</span>
          ) : c.signedIn ? (
            <div class="cn-switch-line">
              <Chip tone="ok">{tr('connectors.signedIn')}</Chip>
              <Button size="sm" disabled={busy !== null} onClick={() => void act('signout', () => api.connectors.signOut(c.name))}>{tr('connectors.signOut')}</Button>
            </div>
          ) : (
            <div class="cn-switch-line">
              {canSignIn && c.needsSignIn ? (
                // The banner above has the one «Entrar» button.
                <span class="meta">{tr('connectors.needsSignIn')}</span>
              ) : canSignIn ? (
                <Button size="sm" disabled={busy !== null} onClick={() => void onSignIn()}>{tr('connectors.signInAction')}</Button>
              ) : (
                <span class="meta">{tr('connectors.signInUnavailable', { why: signInWhy(c) })}</span>
              )}
            </div>
          )}
        </dd>

        {keys.length > 0 && (
          <>
            <dt>{tr('connectors.keys')}</dt>
            <dd>
              <div class="cn-keys">
                {keys.map((k) => (
                  <KeyRow key={k.field} c={c} field={k.field} set={k.set} label={keyLabel(k.field, view, c)} bad={trouble === 'bad-key'} busy={busy} act={act} />
                ))}
              </div>
              <p class="meta cn-hint">{tr('connectors.keyHint')}</p>
            </dd>
          </>
        )}

        {c.source !== 'project' && (
          <>
            <dt>{tr('connectors.where')}</dt>
            <dd>
              <div class="cn-switch-line">
                <span>{scopeText(c)}</span>
                {c.scope && !c.scope.all && (
                  <Button size="sm" disabled={busy !== null} onClick={() => void act('global', () => api.connectors.edit(c.name, { global: true }))}>{tr('connectors.whereAllAction')}</Button>
                )}
              </div>
              <p class="meta cn-hint">{tr('connectors.whereHint')}</p>
            </dd>
          </>
        )}
      </dl>

      <div class="cn-tools-wrap">
        <h3 class="cn-subtitle">{tr('connectors.tools')}{c.tools.length > 0 ? ` (${c.tools.length})` : ''}</h3>
        {c.tools.length > 0 && (
          <p class="meta cn-hint">{tr(c.mode === 'ask' ? 'connectors.tableAskHint' : c.mode === 'all' ? 'connectors.tableAllHint' : 'connectors.tableChooseHint')}</p>
        )}
        <MarkAll c={c} busy={busy} act={act} />
        {c.tools.some((tool) => toolLine(tool.description).more) && <p class="meta cn-hint">{tr('connectors.toolsWritten')}</p>}
        {c.tools.length === 0 ? <p class="meta">{tr('connectors.toolsEmpty')}</p> : (
          <table class="cn-tools">
            <thead>
              <tr>
                <th scope="col">{tr('connectors.tool')}</th>
                <th scope="col">{tr('connectors.toolWhat')}</th>
                <th scope="col">{tr('connectors.toolPermission')}</th>
              </tr>
            </thead>
            <tbody>
              {c.tools.map((tool) => (
                <ToolRow key={tool.name} c={c} tool={tool} busy={busy} act={act} />
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div class="cn-detail-actions">
        <Button size="sm" disabled={busy !== null} onClick={probe}>
          {busy === 'probe' ? tr('connectors.probing') : tr('connectors.probe')}
        </Button>
        {c.source !== 'project' && !editing && <Button size="sm" disabled={busy !== null} onClick={() => setEditing(true)}>{tr('connectors.edit')}</Button>}
        <Button
          variant="danger"
          size="sm"
          disabled={busy !== null}
          onClick={() => removeConnector({ c, title, act, onBack })}
        >{tr('connectors.remove')}</Button>
      </div>
    </section>
  );
}

/** Where it is on, in words; project folders by their last name. */
type Access = 'none' | 'oauth' | 'key';

/**
 * How a remote the person added enters: with an account (a sign-in), a key (a header and a prefix,
 * `Authorization: Bearer …` unless chosen otherwise), or nothing. The choice is saved with
 * «Guardar»; a key's value goes to the secret store and is never shown again. A key already kept
 * shows where it travels, and «Cambiar cabecera» moves it there with the value typed again.
 */
function AccessChoice({ c, busy, act, plain, wantsKey }: { c: ConnectorView; busy: string | null; act: Act; plain: boolean; wantsKey: boolean }) {
  const tr = t.value;
  const start: Access = wantsKey ? 'key' : c.auth;
  const [choice, setChoice] = useState<Access>(start);
  const [header, setHeader] = useState(c.key?.header ?? 'Authorization');
  const [prefix, setPrefix] = useState(c.key?.prefix ?? 'Bearer ');
  const [value, setValue] = useState('');
  useEffect(() => { setChoice(start); }, [c.auth, wantsKey]);
  // A key way in with no key kept (its address moved): the field to put one shows again.
  const newKey = choice === 'key' && (c.auth !== 'key' || !(c.keys?.length));
  const changed = choice !== c.auth || newKey;
  const hints: Record<Access, Key> = { oauth: 'connectors.accessOauthHint', key: 'connectors.accessKeyHint', none: 'connectors.accessNoneHint' };
  const save = async (): Promise<void> => {
    const body = choice === 'key'
      ? { auth: 'key' as const, key: { header: header.trim() || 'Authorization', prefix, value: value.trim() } }
      : { auth: choice };
    const r = await act('access', () => api.connectors.edit(c.name, body), 'connectors.accessSaved');
    if (r.ok) setValue('');
  };
  const confirmAndSave = () => {
    if (c.auth === 'key' && choice !== 'key') {
      askConfirm({ title: tr('connectors.accessDropKeyTitle'), body: tr('connectors.accessDropKeyBody'), action: tr('connectors.accessSave'), danger: true, onYes: () => void save() });
    } else void save();
  };
  return (
    <div class="cn-access">
      <SegmentedControl
        label={tr('connectors.access')}
        size="sm"
        value={choice}
        options={[
          { value: 'oauth', label: tr('connectors.accessOauth') },
          { value: 'key', label: tr('connectors.accessKey') },
          { value: 'none', label: tr('connectors.accessNone') },
        ]}
        onChange={setChoice}
      />
      <p class="meta cn-hint">{tr(hints[choice])}</p>
      {choice === 'key' && c.auth === 'key' && !newKey && c.key && (
        <ChangeHeader c={c} busy={busy} act={act} plain={plain} onDone={() => undefined} />
      )}
      {newKey && (
        <div class="cn-form">
          <KeyFields header={header} prefix={prefix} value={value} onHeader={setHeader} onPrefix={setPrefix} onValue={setValue} plain={plain} />
        </div>
      )}
      {changed && (
        <Button variant="primary" size="sm" disabled={busy !== null || (newKey && !value.trim())} onClick={confirmAndSave}>{tr('connectors.accessSave')}</Button>
      )}
    </div>
  );
}

/** One key: whether it is kept (never its value), and a field to put it or change it. */
function KeyRow({ c, field, set, label, bad, busy, act }: { c: ConnectorView; field: string; set: boolean; label: string; bad: boolean; busy: string | null; act: Act }) {
  const tr = t.value;
  const [open, setOpen] = useState(!set || bad);
  const [value, setValue] = useState('');
  useEffect(() => { if (!set || bad) setOpen(true); }, [set, bad]);
  const save = async (): Promise<void> => {
    const r = await act(`key:${field}`, () => api.connectors.keys(c.name, { [field]: value }), 'connectors.keySaved');
    if (r.ok) { setValue(''); setOpen(false); }
  };
  return (
    <div class="cn-key">
      <span class="cn-key-name">{label}</span>
      <Chip tone={!set ? 'attn' : bad ? 'bad' : 'ok'}>{!set ? tr('connectors.keyMissing') : bad ? tr('connectors.keyBad') : tr('connectors.keySet')}</Chip>
      {open ? (
        <>
          <Input
            class="cn-key-input"
            type="password"
            autoComplete="off"
            spellcheck={false}
            aria-label={label}
            placeholder={tr(set ? 'connectors.keyNew' : 'connectors.keyPut')}
            value={value}
            onInput={(e) => setValue((e.target as HTMLInputElement).value)}
          />
          <Button size="sm" disabled={busy !== null || !value.trim()} onClick={() => void save()}>{tr('connectors.keySave')}</Button>
        </>
      ) : (
        <Button size="sm" disabled={busy !== null} ariaLabel={`${tr('connectors.keyChange')}: ${label}`} onClick={() => setOpen(true)}>{tr('connectors.keyChange')}</Button>
      )}
    </div>
  );
}

/**
 * «Editar»: the name on screen for everyone; the address or the command only with the development
 * tools and only for one the person added (a catalogue entry keeps its own). Changing what it is asks
 * for its permissions again.
 */
function EditForm({ c, title, plain, busy, act, onDone }: { c: ConnectorView; title: string; plain: boolean; busy: string | null; act: Act; onDone: () => void }) {
  const tr = t.value;
  const [label, setLabel] = useState(c.label ?? '');
  const [url, setUrl] = useState(c.url ?? '');
  const [line, setLine] = useState(c.command ? commandLine(c.command) : '');
  const technical = !plain && c.source === 'added';
  const command = parseCommandLine(line);
  const body: ConnectorEdit = { label: label.trim() };
  if (technical && c.kind === 'remote' && url.trim() !== (c.url ?? '')) body.url = url.trim();
  if (technical && c.kind === 'local' && command && JSON.stringify(command) !== JSON.stringify(c.command ?? [])) body.command = command;
  const invalid = label.trim().length > 80
    || (technical && c.kind === 'local' && !command)
    || (technical && c.kind === 'remote' && !/^https?:\/\/\S+$/.test(url.trim()));
  const save = async (): Promise<void> => {
    const r = await act('edit', () => api.connectors.edit(c.name, body), 'connectors.edited');
    if (r.ok) onDone();
  };
  return (
    <section class="cn-pane cn-edit" aria-labelledby="cn-edit-title">
      <h3 id="cn-edit-title" class="cn-subtitle">{tr('connectors.editTitle', { name: title })}</h3>
      <div class="cn-form">
        <Field label={tr('connectors.editLabel')}><Input value={label} maxLength={80} autoComplete="off" placeholder={c.name} onInput={(e) => setLabel((e.target as HTMLInputElement).value)} /></Field>
        <p class="meta cn-hint">{tr('connectors.editLabelHint')}</p>
        {technical && c.kind === 'remote' && (
          <Field label={tr('connectors.addUrlLabel')}><Input class="mono" type="url" value={url} autoComplete="off" spellcheck={false} onInput={(e) => setUrl((e.target as HTMLInputElement).value)} /></Field>
        )}
        {technical && c.kind === 'local' && (
          <Field label={tr('connectors.addCommandLabel')}><Input class="mono" value={line} autoComplete="off" spellcheck={false} onInput={(e) => setLine((e.target as HTMLInputElement).value)} /></Field>
        )}
        {technical && <p class="meta cn-hint">{tr('connectors.editAgainHint')}</p>}
        <div class="cn-detail-actions">
          <Button variant="primary" size="sm" disabled={busy !== null || invalid} onClick={() => void save()}>{tr('connectors.editSave')}</Button>
          <Button variant="ghost" size="sm" onClick={onDone}>{tr('connectors.editCancel')}</Button>
        </div>
      </div>
    </section>
  );
}

/** What a tool does: one line, and under it, when asked for, the whole description as the connector wrote it. */
function ToolWhat({ tool }: { tool: ConnectorToolView }) {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const id = useId();
  const { line, more } = toolLine(tool.description);
  return (
    <td class="cn-tool-what">
      {line || <span class="meta">{tr('connectors.toolNoWhat')}</span>}{' '}
      {more && (
        <Button
          variant="link"
          size="sm"
          aria-expanded={open}
          aria-controls={open ? id : undefined}
          aria-label={`${tr(open ? 'connectors.toolLess' : 'connectors.toolMore')}: ${tool.name}`}
          onClick={() => setOpen(!open)}
        >{tr(open ? 'connectors.toolLess' : 'connectors.toolMore')}</Button>
      )}
      {open && <div class="cn-tool-full" id={id}>{tool.description}</div>}
    </td>
  );
}

function ToolRow({ c, tool, busy, act }: { c: ConnectorView; tool: ConnectorToolView; busy: string | null; act: Act }) {
  const tr = t.value;
  // Only «Elegir» makes each tool editable; the other two modes say what the connector really does,
  // and read-only tools carry their own word so a «Sí» under «Preguntar» is not a contradiction.
  const fixed = c.mode === 'all' || (c.mode === 'ask' && tool.readOnly) ? tr('connectors.toolYes') : tr('connectors.toolAsk');
  const always = tool.always ?? [];
  return (
    <tr>
      <th scope="row">
        <code class="cn-tool-name">{tool.name}</code>{' '}
        {tool.mark ? <MarkChip mark={tool.mark} /> : tool.readOnly && <Chip>{tr('connectors.toolReadOnly')}</Chip>}
      </th>
      <ToolWhat tool={tool} />
      <td class="cn-tool-perm">
        <div class="cn-tool-perm-in">
          {c.mode === 'choose' ? (
            <Select
              class="cn-tool-select"
              aria-label={`${tr('connectors.toolPermission')}: ${tool.name}`}
              value={tool.decision}
              disabled={busy !== null}
              onChange={(e) => void act(`tool:${tool.name}`, () => api.connectors.tool(c.name, tool.name, (e.target as HTMLSelectElement).value as 'yes' | 'ask' | 'no'))}
            >
              <option value="yes">{tr('connectors.toolYes')}</option>
              <option value="ask">{tr('connectors.toolAsk')}</option>
              <option value="no">{tr('connectors.toolNo')}</option>
            </Select>
          ) : <span class="cn-tool-fixed">{fixed}{always.length > 0 ? ` · ${alwaysSummary(always, true)}` : ''}</span>}
          {c.mode === 'choose' && tool.approved && <Chip tone="ok">{tr('connectors.toolAlways')}</Chip>}
          <ToolRules tool={tool} busy={busy} act={act} withSummary={c.mode === 'choose'} />
          <MarkButton c={c} tool={tool} busy={busy} act={act} />
        </div>
      </td>
    </tr>
  );
}
