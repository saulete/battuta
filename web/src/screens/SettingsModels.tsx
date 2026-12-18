import { useEffect, useRef, useState } from 'preact/hooks';
import { shownModelText } from '../model-names.ts';
import { ModelText } from '../components/ModelText.tsx';
import { signal } from '@preact/signals';
import type { ComponentChildren } from 'preact';
import { assistantName } from '../assistants.ts';
import { t, appState, go } from '../store.ts';
import { isOn, officeKey } from '../modules.ts';
import { api, type RuleView } from '../api.ts';
import { projectName } from '../sessions.ts';
import { showToast } from '../toast.ts';
import { askConfirm } from '../confirm.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { Button, EmptyNotice, Field, IconButton, Input, SegmentedControl, StatusBadge, Switch } from '../design/primitives.tsx';
import { Pill } from '../components/Pill.tsx';
import { ModelMenu, EffortPicker, SHIFT_TAB, modelButtonLabel } from '../components/ModelPicker.tsx';
import { dayTime } from '../routines.ts';
import { keyWhy, loginCommand, providerVarName } from '../startup.ts';
import { defaults, allProviders, servesOf, providerModels, loadProviderModels, loadModelSettings, choiceOf, labelOf, modesFor, MODE_ICON, favoriteRefs, followOpencode, assistantsOfModel, effortToSend, readyAssistant } from '../models.ts';
import type { ClaudeCodeSettingsView, OpencodeSettingsView } from '../../../src/shared/api.ts';
import { ASSISTANT_NAMES, KNOWN_ASSISTANTS, LEGACY_ASSISTANT, type AssistantId } from '../../../src/shared/assistants.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { FREE_MODELS_POLICY, TryOpencode, tryOpencodeOpen } from '../components/TryOpencode.tsx';
import { ProviderCard, assistantOn, failed, opencodeComing } from './settings-provider-card.tsx';
import { ProviderAddSection } from './settings-provider-add.tsx';
import { ContextLimitSection } from './settings-context-limit.tsx';
import { namedOf, useConnectorRuleNames } from './rule-connector-names.ts';
import { TrustComputerSwitch } from './SettingsTrustComputer.tsx';

export const permissionsIntroKey = (): 'settings.permissionsIntroOffice' | 'settings.permissionsIntro' =>
  isOn('worktrees') ? 'settings.permissionsIntro' : 'settings.permissionsIntroOffice';

/** A rule of «Permitir siempre» in plain words: no tool syntax on screen. */
export function rulePlain(rule: string, match?: 'args', named?: { connector: string; tool?: string }): string {
  const tr = t.value;
  // Claude Code's `Bash(…)` and an ACP assistant's `Shell(…)` say the same: this command.
  const bash = /^(?:Bash|Shell)\((.*)\)$/s.exec(rule);
  if (bash) return tr(match === 'args' ? 'rulePlain.bashArgs' : 'rulePlain.bash', { what: bash[1]! });
  const fetch = /^WebFetch\(domain:(.*)\)$/.exec(rule);
  if (fetch) return tr('rulePlain.fetch', { what: fetch[1]! });
  if (rule === 'WebSearch') return tr('rulePlain.search');
  const mcp = /^mcp__(.+?)__(.+)$/.exec(rule);
  if (mcp) return tr('rulePlain.mcp', { what: mcp[2]!.replace(/_/g, ' '), server: mcp[1]! });
  const connector = /^connector:([^:]+):(.*)$/.exec(rule);
  // A connector's rule in the person's words: its name on screen and what the tool does (the id and
  // the tool's own name stay in the row's title), never its technical name first.
  if (connector && named) return tr('rulePlain.connectorNamed', { connector: named.connector, tool: connector[2] === '*' ? tr('rulePlain.everyTool') : named.tool ?? connector[2]! });
  if (connector) return tr('rulePlain.connector', { connector: connector[1]!, tool: connector[2] === '*' ? tr('rulePlain.everyTool') : connector[2]! });
  // A web origin a page reads: any of its addresses (GET), or one path with another method; an
  // approval kept before, one path of a GET.
  const web = /^page-source-web:(?:GET|POST)(?: (\S+))?@(.+)$/.exec(rule);
  const host = (origin: string) => { try { return new URL(origin).host; } catch { return origin; } };
  if (web && web[1] === undefined) return tr('rulePlain.pageWeb', { host: host(web[2]!) });
  if (web) return tr('rulePlain.pageSource', { tool: web[1]!, connector: host(web[2]!) });
  // A program a page runs: its command.
  const script = /^page-source-script:(.+)$/.exec(rule);
  if (script) return tr('rulePlain.pageScript', { command: script[1]! });
  // A page's source approved once: a panel reads this tool of this connector.
  const source = /^page-source:([^:]+):(.+)$/.exec(rule);
  if (source) return tr('rulePlain.pageSource', { connector: named?.connector ?? source[1]!, tool: source[2]! });
  // A mailbox of Battuta's own (the account's name, then its actions).
  const mailbox = /^mailbox:(.+):(.*)$/.exec(rule);
  if (mailbox) {
    const actions = mailbox[2] === '*' ? tr('rulePlain.everyAction')
      : mailbox[2]!.split(',').map((a) => tr(`rulePlain.action.${a}` as Key)).join(', ');
    return tr('rulePlain.mailbox', { mailbox: mailbox[1]!, actions });
  }
  return tr('rulePlain.tool', { what: rule });
}

/** Claude Code's card in Ajustes › Asistentes y proveedores: how its sessions enter — the account or the Anthropic key. */
export function EntrySection({ entry }: { entry?: 'key' }) {
  const tr = t.value;
  const st = appState.value?.startup;
  // `#/settings/providers/key` (the notice's «Usar una clave de API») opens on that way in; after
  // that, the server's mode wins.
  const [mode, setMode] = useState<'account' | 'key'>(entry ?? st?.claudeAuth ?? 'account');
  const [key, setKey] = useState('');
  const [test, setTest] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const saved = useRef(st?.claudeAuth ?? 'account');
  useEffect(() => {
    const now = st?.claudeAuth ?? 'account';
    if (saved.current === now) return;
    saved.current = now;
    setMode(now);
  }, [st?.claudeAuth]);
  if (!st) return null;
  const account = st.auth.known && st.auth.kind !== 'none';
  const run = async (fn: () => unknown) => { setBusy(true); try { await fn(); } catch { failed(); } finally { setBusy(false); } };
  const apply = (startup: import('../../../src/shared/api.ts').StartupView) => { const now = appState.value; if (now) appState.value = { ...now, startup }; };
  const saveMode = () => run(async () => {
    if (mode === 'key' && !key.trim() && !st.claudeKey) { failed(); return; }
    const r = await api.setClaudeAuth({ mode, ...(mode === 'key' && key.trim() ? { key: key.trim() } : {}) });
    apply(r.startup);
    setKey('');
    setTest(null);
  });
  const testKey = () => run(async () => {
    const r = await api.testClaudeAuth(key.trim() || undefined);
    setTest({ ok: r.ok, text: r.ok ? tr('settings.entryTestOk') : keyWhy(r.error) });
  });
  const copy = async (text: string) => {
    try { await navigator.clipboard.writeText(text); showToast(tr('startup.guide.copied')); } catch { showToast(text); }
  };
  const check = () => run(async () => { const r = await api.recheck(); apply(r.startup); });
  return (
    <div class="entry-body">
      {/* One name for this part, the row's «Cómo entra»: the choice below carries it for screen readers. */}
      <div class="prov-grid prov-fields">
        <SegmentedControl label={tr('settings.assistantHow')} class="entry-mode" value={mode} onChange={setMode} options={[
          { value: 'key', label: tr('settings.entryKey'), disabled: busy },
          { value: 'account', label: tr('settings.entryAccount'), disabled: busy },
        ]} />
        {/* Only when it is so: Claude Code on, nothing to sign in with. */}
        {st.server && st.code === 'server-login' && appState.value?.claudeCode?.on !== false && <span class="meta" role="status">{tr('startup.state.serverLogin')}</span>}
        {mode === 'account' && (
          <Field layout="row" labelFor={false} label={account ? tr('status.signedAccount') : tr('settings.entryLogin')}>
            {!account && (st.server ? (
              // A server: in Estado's terminal, which gives a link to open anywhere and a code to
              // paste back, as the first start and Estado say; without a terminal, the command to copy.
              <>
                <span class="meta">{tr('startup.guide.accountServerHint')}</span>
                <code class="mono entry-command" title={loginCommand(st)}>{loginCommand(st)}</code>
                <span class="st-inline">
                  {st.terminal && isOn('terminal') && <Button variant="primary" type="button" onClick={() => go('status', 'login')}>{tr('settings.entryLoginAction')}</Button>}
                  <Button type="button" onClick={() => void copy(loginCommand(st))}>{tr('settings.entryCopy')}</Button>
                  <Button type="button" disabled={busy} onClick={() => void check()}>{tr('settings.entryCheck')}</Button>
                </span>
              </>
            ) : (
              <>
                <code class="mono entry-command" title={loginCommand(st)}>{loginCommand(st)}</code>
                <span class="st-inline">
                  <Button type="button" onClick={() => void copy(loginCommand(st))}>{tr('settings.entryCopy')}</Button>
                  <Button type="button" disabled={busy} onClick={() => void check()}>{tr('settings.entryCheck')}</Button>
                  <span class="meta">{tr('settings.entryLoginHint')}</span>
                </span>
              </>
            ))}
            {account && st.claudeAuth !== 'account' && <Button variant="primary" type="button" disabled={busy} onClick={() => void saveMode()}>{tr('settings.entrySave')}</Button>}
          </Field>
        )}
        {mode === 'key' && (
          st.secretsEnvOnly ? (
            <Field layout="row" labelFor={false} label={tr('settings.entryEnv', { name: 'BATTUTA_SECRET_CLAUDE_KEY' })}>
              <span class="st-inline">
                <Button type="button" onClick={() => void copy('BATTUTA_SECRET_CLAUDE_KEY')}>{tr('startup.act.copyVar')}</Button>
                {st.claudeKey && <Button variant="primary" type="button" disabled={busy} onClick={() => void saveMode()}>{tr('settings.entrySave')}</Button>}
              </span>
            </Field>
          ) : (
            <Field layout="row" label={tr('settings.entryKey')}>
              <span class="st-inline">
                <Input class="mono grow" type="password" autoComplete="off" spellcheck={false} placeholder={tr('startup.guide.keyPlaceholder')} value={key} onInput={(e) => { setKey((e.target as HTMLInputElement).value); setTest(null); }} />
                <Button type="button" disabled={busy} onClick={() => void testKey()}>{tr('settings.entryTest')}</Button>
                <Button variant="primary" type="button" disabled={busy || (!key.trim() && !st.claudeKey)} onClick={() => void saveMode()}>{tr('settings.entrySave')}</Button>
                {st.claudeKey && <span class="meta">{tr('settings.entryKeySaved')}</span>}
              </span>
            </Field>
          )
        )}
      </div>
      {mode === 'key' && !st.secretsEnvOnly && <span class="meta">{tr('settings.entryKeyHint')}</span>}
      {test && <span class={`meta prepare-test${test.ok ? ' ok' : ' bad'}`}>{test.text}</span>}
    </div>
  );
}

/** Ajustes › Modelos (spec 6): what new sessions start with, and the favourites. */
export function ModelsSection() {
  const tr = t.value;
  const d = defaults.value;
  const [open, setOpen] = useState(false);
  // The models of the assistants that are on and ready: Claude Code's (and OpenCode's too when
  // both are), or OpenCode's alone. An older server says none: Claude Code's, as before.
  const ready = appState.value?.ready ?? [LEGACY_ASSISTANT];
  const claudeReady = ready.includes('claude-code');
  const opencodeReady = ready.includes('opencode');
  const menuFor = readyAssistant(ready);
  // No assistant can answer: no menu of models that would not work, but what is missing and the ways to fix it.
  const noneReady = !claudeReady && !opencodeReady;
  // OpenCode on but not able to answer (no free models nor a provider that serves it): said, with how.
  const opencodeNotReady = !!appState.value?.opencode?.on && !opencodeReady;
  const canTry = !!appState.value?.opencode?.canTry && !appState.value?.opencode?.on;
  // A saved default no assistant that is on can use: kept, not used, and said.
  const servedBy = d.model ? assistantsOfModel(d.model) : [];
  const unused = !!d.model && !servedBy.some((a) => (ready as string[]).includes(a));
  const offName = servedBy.length ? servedBy.map((a) => (ASSISTANT_NAMES as Record<string, string>)[a] ?? a).join(', ') : null;
  // The effort of the default model, for whichever assistant serves it (OpenCode's engine translates
  // it to its model's levels); ultracode is Claude Code's alone.
  const claudeModel = claudeReady && (!d.model || servedBy.includes('claude-code'));
  const effortFor = claudeModel ? 'claude-code' : d.model && opencodeReady && servedBy.includes('opencode') ? 'opencode' : null;
  const choice = effortFor ? choiceOf(d.model, effortFor) : null;
  // Read and save the starred models by the reference that exists.
  const favorites = favoriteRefs(d.favorites);
  const save = async (x: Parameters<typeof api.setDefaults>[0]) => { try { defaults.value = await api.setDefaults(x); } catch { failed(); } };
  return (
    <section class="st-section">
      <span class="meta">{tr('settings.modelsIntro')}</span>
      <div class="panel prov-card">
        {/* Field rows stacked, each with its own label column, so the model and the effort keep their width. */}
        <div class="prov-grid prov-fields">
          {noneReady ? (
            <Field layout="row" labelFor={false} label={tr('settings.defaultModel')}>
              <span class="meta" role="status">{tr('settings.defaultModelNone')}</span>
              <span class="st-inline">
                {canTry && <Button type="button" onClick={() => { tryOpencodeOpen.value = true; }}>{tr('tryOpencode.title')}</Button>}
                {appState.value?.claudeCode?.on !== false && <Button type="button" onClick={() => { go('settings', 'providers/key'); }}>{tr('settings.defaultModelSignIn')}</Button>}
                <Button type="button" onClick={() => go('settings', 'providers')}>{tr('settings.defaultModelAddProvider')}</Button>
              </span>
            </Field>
          ) : (
            <Field layout="row" labelFor={false} label={tr('settings.defaultModel')}>
              <span>
                <Pill label={<ModelText text={modelButtonLabel(d.model, labelOf(d.model), null, menuFor)} />} menuCls="model-menu" open={open} onToggle={setOpen}>
                  <ModelMenu value={d.model} assistant={menuFor} also={ready.find((a) => a !== menuFor)}
                    onPick={(ref) => { setOpen(false); const by = claudeReady && assistantsOfModel(ref).includes('claude-code') ? 'claude-code' : 'opencode'; void save({ model: ref, ...(effortToSend(choiceOf(ref, by), d.effort, by) ? {} : { effort: null }) }); }}
                    {...(menuFor === 'opencode' ? { onAssistantChooses: () => { setOpen(false); void save({ model: null, effort: null }); } } : {})} />
                </Pill>
              </span>
            </Field>
          )}
          {opencodeNotReady && <span class="meta" role="status">{tr('settings.opencodeNotReady')}</span>}
          {unused && !noneReady && (
            <span class="meta" role="status">
              {offName ? tr('settings.defaultModelOff', { model: shownModelText(d.model), assistant: offName }) : tr('settings.defaultModelGone', { model: shownModelText(d.model) })}
            </span>
          )}
          {choice && (choice.efforts.length > 0 || choice.noEffort) && (
            <Field layout="row" labelFor={false} label={tr('settings.defaultEffort')}>
              <EffortPicker inline choice={choice} assistant={effortFor ?? 'claude-code'} effort={effortToSend(choice, d.effort, effortFor ?? 'claude-code')} onEffort={(e) => void save({ effort: e })}
                ultracode={d.ultracode} onUltracode={(on) => void save({ ultracode: on })} />
            </Field>
          )}
        </div>
      </div>
      {/* Favoritos only once there is one: the star in the model menu is where they are made. */}
      {favorites.length > 0 && (
        <>
          <span class="label st-sub">{tr('settings.favorites')}</span>
          <span class="meta">{tr('settings.favoritesHint')}</span>
          <div class="st-favs">
            {favorites.map((f) => (
              <StatusBadge key={f} icon="star">
                <ModelText text={shownModelText(f)} />
                <IconButton icon="close" size="sm" label={tr('modelMenu.unstar')} onClick={() => void save({ favorites: favorites.filter((x) => x !== f) })} />
              </StatusBadge>
            ))}
          </div>
        </>
      )}
      <ContextLimitSection />
    </section>
  );
}

/** One provider: its key (saved or not, never shown), its fast model, models typed by hand, Probar, Quitar. */
/** An assistant's state beside its name: the dot of Estado and, always, the words. */
function AssistantState({ tone, words }: { tone: 'ok' | 'warn' | 'idle'; words: string }) {
  return <span class="asst-state"><span class={`dot ${tone === 'ok' ? 'dot-ok' : tone === 'warn' ? 'dot-yours' : 'dot-idle'}`} aria-hidden="true" />{words}</span>;
}

/**
 * Where the focus goes after an action of this tab (never after a change from elsewhere): the card's
 * heading once it shows (turned on), or the line's «Encender» (turned off).
 */
function useFocusAfter(onId: string) {
  const want = useRef<'head' | 'on' | null>(null);
  const head = useRef<HTMLHeadingElement>(null);
  const focusOn = () => document.getElementById(onId)?.focus();
  useEffect(() => {
    const el = want.current === 'head' ? head.current : want.current === 'on' ? document.getElementById(onId) : null;
    if (el) { want.current = null; el.focus(); }
  });
  return { want, head, focusOn };
}

/** One of the parts of an assistant's card: how it gets in, which models it uses. */
function AssistantRow({ label, children }: { label: string; children: ComponentChildren }) {
  return <div class="asst-row"><span class="k">{label}</span><div class="asst-body">{children}</div></div>;
}

/**
 * Ajustes › Asistentes y proveedores (spec 6): the assistants, the ones on first and each group
 * by name, never one first for being the usual one; then the providers added, and the ones to add.
 */
export function ProvidersSection({ entry }: { entry?: 'key' }) {
  const tr = t.value;
  useEffect(() => { void loadModelSettings().catch(() => {}); }, []);
  const lang = appState.value?.lang ?? 'es';
  // Keyed by assistant: one turned on or off moves, keeping what it was doing (a try on its way).
  const order = [...KNOWN_ASSISTANTS].sort((a, b) => Number(assistantOn(b)) - Number(assistantOn(a)) || ASSISTANT_NAMES[a].localeCompare(ASSISTANT_NAMES[b], lang));
  return (
    <section class="st-section">
      <h2 class="label st-sub">{tr('settings.assistantsTitle')}</h2>
      <div class="asst-list">
        {order.map((a) => (a === 'claude-code' ? <ClaudeCodeAssistant key={a} entry={entry} /> : <OpenCodeAssistant key={a} />))}
      </div>
      <h2 class="label st-sub">{tr('settings.providersList')}</h2>
      <span class="meta">{tr('settings.providersIntro')}</span>
      {allProviders.value.length === 0 && <EmptyNotice>{tr('settings.providersNone')}</EmptyNotice>}
      {allProviders.value.map((p) => <ProviderCard key={p.id} p={p} />)}
      <ProviderAddSection />
    </section>
  );
}

/**
 * OpenCode: its card while on, one line while off. Turning it on asks first (what
 * it is, the download and where the text goes; once more in the Office profile) and downloads its
 * program: it is on once that is checked. A failure is said with «Reintentar», on its line too; a click
 * while it downloads stops it; turning it off with sessions running asks first. Its free models' switch
 * (after the warning of where the text goes) only with it on. One component for both forms, so
 * «Probar sin cuenta ni clave» keeps going when the line becomes the card.
 */
function OpenCodeAssistant() {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const [v, setV] = useState<OpencodeSettingsView | null>(null);
  const [busy, setBusy] = useState(false);
  const [trying, setTrying] = useState(false);
  const f = useFocusAfter('opencode-turn-on');
  const sw = useRef<HTMLButtonElement>(null);
  /** Its view, and whether its program is on its way, for the order at once (never a render behind). */
  const take = (n: OpencodeSettingsView) => { opencodeComing.value = n.program?.state === 'downloading'; setV(n); };
  const load = () => api.opencodeSettings().then(take, () => {});
  // Read again when another tab (or the end of a download) turns it on or off: the server says so.
  const live = appState.value?.opencode?.on;
  useEffect(() => { void load(); }, [live]);
  // While its program comes, asked again every two seconds (it survives closing Ajustes: the server keeps it).
  useEffect(() => {
    if (v?.program?.state !== 'downloading') return;
    const timer = setInterval(() => { void load(); }, 2000);
    return () => clearInterval(timer);
  }, [v?.program?.state]);
  useEffect(() => () => { opencodeComing.value = false; }, []);
  const downloading = v?.program?.state === 'downloading';
  if (!v) return null;
  const changed = (next: OpencodeSettingsView) => {
    take(next);
    // Every part of the page that offers OpenCode follows at once (the server tells the other tabs).
    if (appState.value) {
      followOpencode(appState.value.opencode?.on, next.opencode.on);
      appState.value = { ...appState.value, opencode: { ...next.opencode, freeModels: next.freeModels.on } };
    }
  };
  const setOpencode = async (on: boolean) => {
    setBusy(true);
    try {
      const next = await api.setOpencode(on);
      changed(next);
      // Nothing moved (a download that failed at once): the focus waits for no change from elsewhere.
      if ((next.opencode.on || next.program?.state === 'downloading') !== on) f.want.current = null;
    } catch { f.want.current = null; failed(); } finally { setBusy(false); }
  };
  const mb = (bytes: number) => new Intl.NumberFormat(lang, { style: 'unit', unit: 'megabyte', maximumFractionDigits: 0 }).format(bytes / 1e6);
  const ready = v.program?.state === 'ready';
  const on = live ?? v.opencode.on;
  const turnOnOpencode = () => {
    // Its program already here: nothing to download, nothing more to say than what it is.
    const body = ready || !v.sizes ? tr('settings.opencodeOnBodyReady') : tr('settings.opencodeOnBody', { download: mb(v.sizes.download), disk: mb(v.sizes.disk) });
    const action = tr(ready ? 'settings.opencodeOnActionReady' : 'settings.opencodeOnAction');
    const yes = () => { f.want.current = 'head'; return setOpencode(true); };
    const back = () => f.focusOn();
    // One question for everyone, with the whole warning: what goes where, and other people's data.
    askConfirm({ title: tr('settings.opencodeOnTitle'), body: `${body}\n\n${tr('settings.opencodeOthers')}`, action, danger: true, onYes: yes, onNo: back });
  };
  // How many run is asked again right before: sessions started since Ajustes opened count too.
  const turnOffOpencode = async () => {
    const running = (await api.opencodeSettings().catch(() => v)).running;
    const off = () => { f.want.current = 'on'; return setOpencode(false); };
    if (running > 0) askConfirm({ title: tr('settings.opencodeOffTitle'), body: running === 1 ? tr('settings.opencodeOffBodyOne') : tr('settings.opencodeOffBody', { n: running }), action: tr('settings.opencodeOffAction'), danger: true, onYes: off, onNo: () => sw.current?.focus() });
    else await off();
  };
  // With Claude Code turned off it is the last one on: kept, and said.
  const last = on && appState.value?.claudeCode?.chosen === false;
  const why = v.opencode.why === 'server' ? tr('settings.opencodeServer') : v.opencode.why === 'unsupported' ? tr('settings.opencodeUnsupported') : last ? tr('settings.opencodeLast') : null;
  const failure = v.program?.state === 'failed' ? tr(`engine.opencodeDownload.${v.program.reason ?? 'other'}` as never) : null;
  const free = v.freeModels;
  const set = async (on: boolean) => {
    setBusy(true);
    try { changed(await api.setFreeModels(on)); } catch { failed(); } finally { setBusy(false); }
  };
  // One question for everyone, with the whole warning: outside providers, and other people's data.
  const turnOn = () => askConfirm({
    title: tr('settings.freeModelsTitle'), body: `${tr('settings.freeModelsWarning')}\n\n${tr('settings.freeModelsOthers')}\n\n${tr('settings.freeModelsPolicy')} ${FREE_MODELS_POLICY}`, action: tr('settings.freeModelsOn'), danger: true,
    onYes: () => set(true),
  });
  // «Probar sin cuenta ni clave»: both switches in one step, while they are not both on.
  // Kept while it is being tried, so its progress and its result stay in view.
  const canTry = !!appState.value?.opencode?.canTry && (trying || (!(on && free.on) && !downloading));
  const tryPanel = canTry && (
    <div class="panel try-shortcut">
      <strong>{tr('tryOpencode.title')}</strong>
      <span class="meta">{tr('tryOpencode.hint')}</span>
      {trying ? <TryOpencode onDone={() => void load()} /> : <Button type="button" onClick={() => setTrying(true)}>{tr('tryOpencode.open')}</Button>}
    </div>
  );
  const retry = failure && v.opencode.allowed && <Button type="button" disabled={busy} onClick={() => { f.want.current = 'head'; void setOpencode(true); }}>{tr('settings.opencodeRetry')}</Button>;
  const name = <>{ASSISTANT_NAMES.opencode} <StatusBadge>{tr('settings.opencodeBeta')}</StatusBadge></>;
  if (!on && !downloading) {
    const reason = why ?? (failure ? tr('settings.opencodeFailed', { why: failure }) : null);
    return (
      <div class="asst-line" role="group" aria-labelledby="opencode-switch">
        <div class="asst-line-row">
          <span id="opencode-switch" class="asst-name">{name}</span>
          <span class="meta">· {tr('settings.assistantOff')}</span>
          <span class="spacer" />
          {retry || <Button id="opencode-turn-on" type="button" disabled={busy || !v.opencode.allowed} onClick={turnOnOpencode}>{tr('settings.assistantTurnOn')}</Button>}
        </div>
        {reason && <span id="opencode-state" class="meta" role="status">{reason}</span>}
        {tryPanel}
      </div>
    );
  }
  const answers = !!appState.value?.opencode?.ready;
  const providers = allProviders.value.some((p) => servesOf(p).includes('opencode'));
  return (
    <section class="panel prov-card asst-card" aria-labelledby="opencode-switch">
      <div class="asst-head">
        <h3 id="opencode-switch" class="asst-name" ref={f.head} tabIndex={-1}>{name}</h3>
        <AssistantState tone={answers ? 'ok' : downloading ? 'idle' : 'warn'} words={tr(downloading ? 'settings.assistantDownloading' : answers ? 'settings.assistantReady' : 'settings.assistantMissing')} />
        <span class="spacer" />
        {/* While it downloads it reads as on (busy): a click stops it. «en pruebas» is part of its name. */}
        <button ref={sw} type="button" role="switch" aria-checked={true} aria-busy={downloading} aria-labelledby="opencode-switch" aria-describedby="opencode-state"
          disabled={busy} aria-disabled={last || undefined} class="switch on"
          onClick={() => { if (last) return; if (downloading) { f.want.current = 'on'; void setOpencode(false); } else void turnOffOpencode(); }}><span /></button>
      </div>
      <span class="meta">{why ?? tr('settings.opencodeHint')}</span>
      {tryPanel}
      <AssistantRow label={tr('settings.assistantHow')}>
        <span id="opencode-state" class="meta" role="status">
          {downloading ? tr('settings.opencodeDownloading') : failure ? tr('settings.opencodeFailed', { why: failure }) : ready ? tr('settings.opencodeProgram', { version: v.program?.version ?? '' }) : tr('settings.opencodeProgramAbsent')}
        </span>
        {retry}
      </AssistantRow>
      {on && (
        <AssistantRow label={tr('settings.assistantModels')}>
            <div class="st-inline">
              <Switch checked={free.on} aria-labelledby="free-models" disabled={busy || (!free.on && !free.allowed)} onChange={(next) => (next ? turnOn() : void set(false))} />
              <span id="free-models" class="label">{tr('settings.freeModels')}</span>
            </div>
            <span class="meta">{free.allowed ? tr('settings.freeModelsHint') : tr(free.why === 'server' ? 'settings.freeModelsServer' : 'settings.freeModelsMachine')}</span>
            {providers && <span class="meta">{tr('settings.opencodeModelsProviders')}</span>}
        </AssistantRow>
      )}
      {!answers && on && !downloading && <span class="meta" role="note">{tr('settings.opencodeNotReady')}</span>}
    </section>
  );
}

/**
 * Claude Code: its card while on, one line while off. Never off while it is the last
 * one on or the other cannot answer yet: kept on, with the reason. Turning it off asks first, with what it
 * cuts counted right before (sessions working, waiting for the person, background tasks, /loop,
 * routines). Its card holds how it gets in (key, account or provider) and which models it uses.
 */
function ClaudeCodeAssistant({ entry }: { entry?: 'key' }) {
  const tr = t.value;
  const [v, setV] = useState<ClaudeCodeSettingsView | null>(null);
  const [busy, setBusy] = useState(false);
  const f = useFocusAfter('claude-code-turn-on');
  const sw = useRef<HTMLButtonElement>(null);
  const load = () => api.claudeCodeSettings().then((n) => { setV(n); return n; }, () => null);
  // Read again when another tab or the other switch changes it: the server says so.
  const live = appState.value?.claudeCode;
  const other = appState.value?.opencode;
  useEffect(() => { void load(); }, [live?.on, live?.chosen, other?.on, other?.ready]);
  const on = live?.on ?? v?.claudeCode.on ?? true;
  const set = async (next: boolean) => {
    setBusy(true);
    try {
      const n = await api.setClaudeCode(next);
      setV(n);
      if (appState.value) appState.value = { ...appState.value, claudeCode: n.claudeCode };
      if (n.claudeCode.on !== next) f.want.current = null;
    } catch { f.want.current = null; failed(); } finally { setBusy(false); }
  };
  const name = ASSISTANT_NAMES['claude-code'];
  if (!on) {
    return (
      <div class="asst-line" role="group" aria-labelledby="claude-code-switch">
        <div class="asst-line-row">
          <span id="claude-code-switch" class="asst-name">{name}</span>
          <span class="meta">· {tr('settings.assistantOff')}</span>
          <span class="spacer" />
          <Button id="claude-code-turn-on" type="button" disabled={busy} onClick={() => { f.want.current = 'head'; void set(true); }}>{tr('settings.assistantTurnOn')}</Button>
        </div>
      </div>
    );
  }
  const count = (n: number, one: Key, many: Key) => (n === 0 ? null : n === 1 ? tr(one) : tr(many, { n }));
  const turnOff = async () => {
    // Counted right before: what started since Ajustes opened counts too. One question at a time.
    setBusy(true);
    const now = (await load()) ?? v;
    setBusy(false);
    if (!now || now.problem) return;
    const i = now.impact;
    const lines = [
      count(i.working, 'settings.claudeCodeOffWorkingOne', 'settings.claudeCodeOffWorking'),
      count(i.waiting, 'settings.claudeCodeOffWaitingOne', 'settings.claudeCodeOffWaiting'),
      count(i.tasks, 'settings.claudeCodeOffTasksOne', 'settings.claudeCodeOffTasks'),
      count(i.crons, 'settings.claudeCodeOffCronsOne', 'settings.claudeCodeOffCrons'),
      count(i.routines, 'settings.claudeCodeOffRoutinesOne', 'settings.claudeCodeOffRoutines'),
      count(i.scheduled ?? 0, 'settings.claudeCodeOffScheduledOne', 'settings.claudeCodeOffScheduled'),
    ].filter((x): x is string => x !== null);
    const body = [tr('settings.claudeCodeOffIntro'), lines.length ? lines.map((l) => `• ${l}`).join('\n') : tr('settings.claudeCodeOffNothing'), tr(officeKey('settings.claudeCodeOffAlways', 'settings.claudeCodeOffAlwaysOffice'))].join('\n\n');
    askConfirm({ title: tr('settings.claudeCodeOffTitle'), body, action: tr('settings.claudeCodeOffAction'), danger: true, onYes: () => { f.want.current = 'on'; return set(false); }, onNo: () => sw.current?.focus() });
  };
  // Why it cannot be turned off now, in words; never a switch that does nothing.
  const problem = v?.problem ?? null;
  const why = problem ? tr(problem === 'last-assistant' ? 'settings.claudeCodeLast' : 'settings.claudeCodeOtherNotReady') : null;
  const ready = !!appState.value?.ready?.includes('claude-code');
  const coming = appState.value?.startup?.code === 'engine-downloading';
  const providers = allProviders.value.some((p) => servesOf(p).includes('claude-code'));
  return (
    <section class="panel prov-card asst-card" aria-labelledby="claude-code-switch">
      <div class="asst-head">
        <h3 id="claude-code-switch" class="asst-name" ref={f.head} tabIndex={-1}>{name}</h3>
        <AssistantState tone={ready ? 'ok' : coming ? 'idle' : 'warn'} words={tr(ready ? 'settings.assistantReady' : coming ? 'settings.assistantDownloading' : 'settings.assistantMissing')} />
        <span class="spacer" />
        {/* Kept on with its reason: still reachable with Tab, so the reason is heard; a click does nothing. */}
        <button ref={sw} type="button" role="switch" aria-checked={true} aria-labelledby="claude-code-switch" aria-describedby="claude-code-state"
          aria-disabled={busy || !!problem} class="switch on"
          onClick={() => { if (busy || problem) return; void turnOff(); }}><span /></button>
      </div>
      <span id="claude-code-state" class="meta" aria-live="polite">
        {(live ?? v?.claudeCode)?.forced ? tr('settings.claudeCodeForced') : why ?? tr('settings.claudeCodeHint')}
      </span>
      <AssistantRow label={tr('settings.assistantHow')}><EntrySection entry={entry} /></AssistantRow>
      <AssistantRow label={tr('settings.assistantModels')}><span class="meta">{tr(providers ? 'settings.claudeModelsProviders' : 'settings.claudeModels')}</span></AssistantRow>
    </section>
  );
}

/** Ajustes › Permisos (spec 6): the starting mode, «Permitir saltarse los permisos», and «Permitir siempre» in plain words. */
export function PermissionsSection() {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const d = defaults.value;
  const [rules, setRules] = useState<RuleView[] | null>(null);
  const [project, setProject] = useState('');
  // A connector's rule names the tool by its technical id, which the person never sees: its name on
  // screen and a short line of what the tool does come from the connectors' own view.
  const named = useConnectorRuleNames(rules);
  const load = () => api.rules().then(setRules, () => setRules([]));
  useEffect(() => { void load(); }, []);
  const save = async (x: Parameters<typeof api.setDefaults>[0]) => { try { defaults.value = await api.setDefaults(x); } catch { failed(); } };
  const remove = async (r: RuleView) => {
    try { await api.removeRule(r.id); } catch { failed(); return; }
    await load();
    showToast(tr('settings.removed'), async () => { await api.restoreRule(r.id); await load(); });
  };
  const paths = [...new Set((rules ?? []).map((r) => r.projectPath))];
  const shown = (rules ?? []).filter((r) => !project || r.projectPath === project).sort((a, b) => b.createdAt - a.createdAt);
  return (
    <section class="st-section">
      <span class="label st-sub">{tr('settings.permissionsDefault')}</span>
      <div class="st-choice" role="radiogroup" aria-label={tr('settings.permissionsDefault')}>
        {modesFor(true, d.allowBypass, d.permissionMode).map((m) => (
          <button key={m} type="button" role="radio" aria-checked={m === d.permissionMode} class={`menu-item mode-item${m === d.permissionMode ? ' on' : ''}${m === 'bypassPermissions' ? ' danger' : ''}`} onClick={() => void save({ permissionMode: m })}>
            <DesignIcon name={MODE_ICON[m] ?? 'hand'} size={18} class="mode-icon" />
            <span class="mode-text"><span class="mode-name">{tr(`modes.${m}` as Key)}</span><span class="mode-help">{tr(`modeHelp.${m}` as Key)}</span></span>
            {m === d.permissionMode && <DesignIcon name="check" size={14} class="tick" />}
          </button>
        ))}
      </div>
      <div class="st-inline">
        <Switch checked={d.allowBypass} aria-labelledby="allow-bypass" onChange={(next) => void save({ allowBypass: next })} />
        <span id="allow-bypass" class="label">{tr('settings.allowBypass')}</span>
      </div>
      <span class="meta">{tr('settings.allowBypassHint', { key: SHIFT_TAB })}</span>
      <TrustComputerSwitch />
      <span class="label st-sub">{tr('settings.alwaysTitle')}</span>
      <span class="meta">{tr(permissionsIntroKey())}</span>
      {rules && rules.length > 0 && paths.length > 1 && (
        <SegmentedControl
          label={tr('settings.filter')}
          value={project}
          onChange={setProject}
          options={[
            { value: '', label: tr('settings.projectAll') },
            ...paths.map((p) => ({ value: p, label: p ? projectName(p) : tr('settings.allProjects') })),
          ]}
        />
      )}
      {rules && (shown.length === 0 ? <EmptyNotice>{tr('settings.noRules')}</EmptyNotice> : (
        <div class="panel st-list">
          {shown.map((r) => (
            <div key={r.id} class="st-row">
              <span class="st-rule grow" title={r.rule}>{rulePlain(r.rule, (r as RuleView & { match?: 'args' }).match, namedOf(r.rule, named))}{r.kind === 'mailbox' && r.actor ? ` · ${tr('rulePlain.forActor', { actor: tr(`rulePlain.actor.${r.actor.kind}` as Key, { id: r.actorName ?? r.actor.id.slice(0, 8) }) })}` : ''}</span>
              <span class="meta">{r.assistant ? `${assistantName(r)} · ` : ''}{r.projectPath ? projectName(r.projectPath) : tr('settings.allProjects')}{r.by ? ` · ${tr('settings.ruleBy', { name: r.by.name })}` : ''} · {dayTime(lang, r.createdAt).split(' ')[0]}</span>
              <Button variant="ghost" class="danger-ghost" type="button" onClick={() => void remove(r)}>{tr('settings.remove')}</Button>
            </div>
          ))}
        </div>
      ))}
      <span class="meta">{tr('settings.claudeRulesToo')}</span>
    </section>
  );
}
