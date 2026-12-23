import { useEffect, useState } from 'preact/hooks';
import { LanguagePicker } from '../components/LanguagePicker.tsx';
import { resolveActiveSkin, saveUiPrefs } from '../ui-prefs.ts';
import { overlayOpen } from '../overlay.ts';
import { t, appState, routeId, route, routeRest, go } from '../store.ts';
import { api, ApiError } from '../api.ts';
import { projects } from '../sessions.ts';
import { showToast } from '../toast.ts';
import { askConfirm } from '../confirm.ts';
import { Button, EmptyNotice, Field, IconButton, Input, Page, SegmentedControl, Sheet, useMedia } from '../design/primitives.tsx';
import { NARROW_QUERY } from '../design/layout.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { Status } from './Status.tsx';
import { Coordination } from './SettingsCoordination.tsx';
import { failed, useGeneral } from './settings-general.ts';
import { warningCount } from '../warnings.ts';
import { ModelsSection, ProvidersSection, PermissionsSection } from './SettingsModels.tsx';
import { LevelsSection } from './SettingsLevels.tsx';
import { ServerSection } from './SettingsServer.tsx';
import { SelfUpdateBlock } from './SettingsUpdate.tsx';
import { ReleaseBlock } from './SettingsRelease.tsx';
import type { Key } from '../../../src/shared/i18n/t.ts';
import type { SkinId } from '../../../src/shared/api.ts';
import { askClose, canClose } from '../close.ts';
import { ModulesSection } from './Modules.tsx';
import { NetworkSection } from './SettingsNetwork.tsx';
import { MailSettingsSection } from './SettingsMail.tsx';
import { HistorySettings } from '../panels/HistoryPanel.tsx';
import { BackupSection } from './BackupSettings.tsx';
import { TracingSection } from './SettingsTracing.tsx';
import { ShortcutsSection } from './SettingsShortcuts.tsx';
import { ConnectedFoldersSection } from './SettingsFolders.tsx';
import { ConnectorsSection } from './SettingsConnectors.tsx';
import { FolderTrustSection } from './SettingsTrust.tsx';
import { SourceLink } from './SettingsSource.tsx';
import { InstallApp } from '../components/InstallApp.tsx';
import { FirstStepsGuide } from '../first-steps/index.ts';
import { DemoProjectCard } from '../components/DemoProjectCard.tsx';
import { groupLabel, groupSections, sectionFor, sectionGroup, tracingEnabled } from './settings-sections.ts';
import { isOn, officeKey, technicalOn } from '../modules.ts';
import { SettingsMenu, SettingsMobilePicker, SettingsTabs } from './SettingsNav.tsx';

export const showsCloneDir = (): boolean => isOn('vcs');

/** After a change of language: said in the language just chosen, never in the one left. */
export const sayLangRestart = (): void => { showToast(t.value('status.langRestart')); };

const lang = () => appState.value?.lang ?? 'es';
const SKIN_OPTIONS: readonly { id: SkinId; label: Key }[] = [
  { id: 'warm', label: 'design.skins.warm' },
  { id: 'corp', label: 'design.skins.corp' },
  { id: 'terra', label: 'design.skins.terra' },
];


function Notifications() {
  const tr = t.value;
  const s = appState.value;
  if (!s) return null;
  const set = async (v: 'on' | 'off') => {
    if (v === 'on' && 'Notification' in window && Notification.permission !== 'granted') await Notification.requestPermission().catch(() => 'denied');
    try { await api.setNotifications(v); } catch { failed(); return; }
    appState.value = { ...s, notifications: v };
  };
  return (
    <section class="st-section">
      <div class="st-line">
        <span class="st-label">{tr('settings.notifications')}</span>
        <SegmentedControl
          label={tr('settings.notifications')}
          size="sm"
          value={s.notifications === 'on' ? 'on' : 'off'}
          options={[
            { value: 'on', label: tr('settings.notifyOn') },
            { value: 'off', label: tr('settings.notifyOff') },
          ]}
          onChange={(v) => void set(v)}
        />
      </div>
      <span class="meta ds-meta">{tr(officeKey('settings.notifyWhat', 'settings.notifyWhatOffice'))}</span>
      <span class="meta ds-meta">{tr('settings.notifyNotFront')}</span>
      <span class="lbl st-sub">{tr('settings.remoteTitle')}</span>
      <span class="meta ds-meta">{tr('settings.remoteNote')}</span>
    </section>
  );
}

function Cleanup() {
  const tr = t.value;
  const [data, setData] = useState<{ mode: 'test' | 'real'; log: string[] } | null>(null);
  const [showLog, setShowLog] = useState(false);
  /** Chosen (also kept as it was, once seen here): Estado offers the real mode no more. */
  const chosen = () => { const s = appState.value; if (s?.cleanupOffer) { const { cleanupOffer: _, ...rest } = s; appState.value = rest; } };
  const load = () => api.cleanup().then(setData, () => {});
  const choose = (m: 'test' | 'real') => api.setCleanupMode(m).then(() => { chosen(); return load(); });
  useEffect(() => {
    void api.cleanup().then((d) => {
      setData(d);
      // Opened from Estado's offer: seeing the choice here answers it, whatever is kept.
      if (appState.value?.cleanupOffer) void choose(d.mode).catch(() => {});
    }, () => {});
  }, []);
  if (!data) return null;
  return (
    <section class="st-section">
      <div class="st-line">
        <SegmentedControl
          label={tr('worktree.cleanup')}
          size="sm"
          value={data.mode}
          options={[
            { value: 'test', label: tr('settings.modeTest') },
            { value: 'real', label: tr('settings.modeReal') },
          ]}
          onChange={(m) => (m === 'real' && data.mode !== 'real'
            // Switching to real mode is what starts removing: it confirms (spec 8).
            ? askConfirm({ title: tr('worktree.confirmRealTitle'), body: tr('worktree.confirmRealBody'), action: tr('worktree.modeRealShort'), danger: true, onYes: () => choose('real') })
            : void choose(m))}
        />
        <span class="meta ds-meta">{tr(data.mode === 'test' ? 'worktree.modeTest' : 'worktree.modeReal')}</span>
      </div>
      <span class="meta ds-meta">{tr('settings.cleanupRule')}</span>
      <Button variant="link" class="st-link" type="button" ariaExpanded={showLog} onClick={() => setShowLog(!showLog)}>{tr(showLog ? 'settings.hideLog' : 'settings.showLog')}</Button>
      {showLog && <pre class="code ds-mono st-log">{data.log.join('\n') || '—'}</pre>}
    </section>
  );
}

function TrashList() {
  const tr = t.value;
  const l = lang();
  const [items, setItems] = useState<{ id: string; kind: 'session' | 'file'; name: string; expires: number; taken: boolean; outside: boolean; lost?: boolean; where?: string }[] | null>(null);
  /** The entry being restored: its button waits, so a second click never makes a second copy. */
  const [busy, setBusy] = useState<string | null>(null);
  const load = () => api.trash().then(setItems, () => setItems([]));
  useEffect(() => { void load(); }, []);
  if (!items) return null;
  const once = (tid: string, run: typeof load) => {
    if (busy) return;
    setBusy(tid);
    void run().finally(() => setBusy(null));
  };
  // A file whose place is taken comes back only as a copy, next to it; a clash found on
  // «Restaurar» (something appeared meanwhile) shows the list again with that choice. A session
  // has no copy: its clash is a plain failure.
  const restore = (x: { id: string; kind: string }) => once(x.id, () => api.restoreTrash(x.id).then(load, (e: unknown) => {
    // Its place swapped for a link, or forbidden: said as such, nothing restored.
    const why = e instanceof ApiError ? (e.body as { error?: string } | null)?.error : undefined;
    if (why === 'place-changed' || why === 'forbidden') { showToast(tr(why === 'forbidden' ? 'trash.placeForbidden' : 'trash.placeChanged')); return load(); }
    // A session this version cannot read: it stays in the trash, as it was.
    if (why === 'record-unreadable') { showToast(tr('trash.recordUnreadable')); return load(); }
    if (x.kind === 'file' && e instanceof ApiError && e.status === 409) { showToast(tr('trash.takenNow')); return load(); }
    failed();
  }));
  const restoreCopy = (tid: string) => once(tid, () => api.restoreTrashCopy(tid).then((r) => { showToast(tr('trash.restoredAs', { path: r.path })); return load(); }, failed));
  return (
    <section class="st-section">
      <span class="meta ds-meta">{tr('trash.intro')}</span>
      {items.length === 0 ? <EmptyNotice class="ds-meta">{tr('trash.empty')}</EmptyNotice> : (
        <div class="panel ds-sheet ds-sheet--flat ds-sheet--unpadded st-list">
          {items.map((x) => (
            <div key={x.id} class="st-row">
              <span class="st-grow">{x.name}</span>
              {x.outside && <span class="meta ds-meta">{tr('outside.title')}</span>}
              {x.taken && <span class="meta ds-meta">{tr('trash.taken')}</span>}
              {/* Found in the trash with no entry: where it is, never a guessed «Restaurar», never purged. */}
              {x.lost ? <span class="meta ds-meta mono ds-mono">{tr('trash.lost', { where: x.where ?? '' })}</span>
                : <span class="meta ds-meta ds-num">{tr('trash.until', { when: new Intl.DateTimeFormat(l, { day: 'numeric', month: 'short' }).format(x.expires) })}</span>}
              {x.lost ? null : x.taken
                ? <Button size="sm" type="button" tip={tr('trash.takenHint')} disabled={busy !== null} onClick={() => restoreCopy(x.id)}>{tr('trash.restoreCopy')}</Button>
                : <Button size="sm" type="button" disabled={busy !== null} onClick={() => restore(x)}>{tr('trash.restore')}</Button>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/** Apariencia e idioma (spec 6), skin (cuando no está fijado), y cómo instalar Battuta como aplicación (spec 4). */
function Appearance() {
  const tr = t.value;
  const [g, save] = useGeneral();
  const { skin, locked } = resolveActiveSkin(appState.value);
  const chooseSkin = (id: SkinId) => {
    if (locked) return;
    document.documentElement.dataset.skin = id;
    saveUiPrefs({ skin: { id } });
  };
  return (
    <section class="st-section">
      {g && (
        <div class="st-line">
          <span class="st-label">{tr('status.theme')}</span>
          <SegmentedControl
            label={tr('status.theme')}
            size="sm"
            value={g.theme}
            options={(['light', 'dark', 'system'] as const).map((x) => ({
              value: x,
              label: tr(`status.themes.${x}`),
            }))}
            onChange={(x) => void save({ theme: x })}
          />
        </div>
      )}
      {!locked && (
        <div class="st-line">
          <span class="st-label">{tr('design.skinLabel')}</span>
          <SegmentedControl
            label={tr('design.skinLabel')}
            size="sm"
            value={skin}
            options={SKIN_OPTIONS.map((opt) => ({
              value: opt.id,
              label: tr(opt.label),
            }))}
            onChange={chooseSkin}
          />
        </div>
      )}
      <a href="#/design" class="st-design-link">
        <DesignIcon name="palette" size={15} />
        <span>{tr('design.menu')}</span>
      </a>
      {g && (
        <>
          <LanguagePicker id="settings-language" class="st-line" labelClass="st-label" selectClass="st-select" onSaved={sayLangRestart} />
          <InstallApp />
        </>
      )}
    </section>
  );
}

/** «Recientes» in the rail: the sessions that did something in the last N hours, 1 to 168; this person's. */
function RecentHours() {
  const tr = t.value;
  const [v, setV] = useState<string | null>(null);
  const now = appState.value?.ui.recents?.hours ?? 20;
  const value = v ?? String(now);
  const n = Number(value);
  const ok = Number.isInteger(n) && n >= 1 && n <= 168;
  return (
    <section class="st-section">
      <span class="lbl" id="recent-hours">{tr('settings.recentsLabel')}</span>
      <div class="st-line">
        <Input class="st-num ds-num" type="number" min={1} max={168} value={value} aria-labelledby="recent-hours" onInput={(e) => setV((e.target as HTMLInputElement).value)} />
        <span class="meta ds-meta">{tr('settings.recentsUnit')}</span>
        <Button size="sm" type="button" disabled={!ok || n === now} onClick={() => { saveUiPrefs({ recents: { hours: n } }); setV(null); }}>{tr('status.save')}</Button>
      </div>
      <span class="meta ds-meta">{tr('settings.recentsHint')}</span>
    </section>
  );
}

/** Where Battuta clones and keeps its data (spec 6). */
function Folders() {
  const tr = t.value;
  const [g, save] = useGeneral();
  const [clone, setClone] = useState<string | null>(null);
  const [err, setErr] = useState<Key | null>(null);
  if (!g) return null;
  const value = clone ?? g.cloneDir;
  // Refused when saved: a forbidden place, or not a full path, said under the field.
  const why = (e: unknown) => {
    const key: Key | null = e instanceof ApiError && e.status === 400 ? (e.message === 'forbidden' ? 'settings.cloneDirForbidden' : e.message === 'bad-folder' ? 'settings.cloneDirBad' : null) : null;
    setErr(key);
    return key !== null;
  };
  return (
    <section class="st-section">
      {showsCloneDir() && (
        <>
          <Field label={tr('status.cloneDir')} error={err ? tr(err) : undefined}>
            <div class="st-line">
              <Input class="mono ds-mono st-grow" value={value} onInput={(e) => { setClone((e.target as HTMLInputElement).value); setErr(null); }} />
              <Button size="sm" type="button" disabled={!value.trim() || value === g.cloneDir} onClick={() => { setErr(null); void save({ cloneDir: value.trim() }, why); }}>{tr('status.save')}</Button>
            </div>
          </Field>
          <span class="meta ds-meta">{tr('settings.cloneDirHint')}</span>
        </>
      )}
      <span class="lbl st-sub">{tr('status.dataDir')}</span>
      <span class="mono ds-mono st-path">{g.dataDir}</span>
      <span class="meta ds-meta">{tr('settings.dataDirHint')}</span>
    </section>
  );
}

function About() {
  const tr = t.value;
  const s = appState.value;
  if (!s) return null;
  const claude = s.checks.find((c) => c.id === 'claude')?.version;
  return (
    <section class="st-section">
      {/* The source next to the version it is the source of (AGPL §13). */}
      <span>{tr('settings.aboutLine', { version: s.version })}{s.source ? ' · ' : ''}<SourceLink /></span>
      {claude && <span class="meta ds-meta">{tr('settings.aboutClaude', { version: claude })}</span>}
      <Button variant="link" class="st-link" type="button" onClick={() => go('status')}>{tr('settings.seeStatus')}</Button>
      <SelfUpdateBlock />
      <ReleaseBlock />
      {canClose() && <div class="st-line"><Button type="button" ariaHaspopup="dialog" onClick={() => void askClose()}>{tr('close.button')}</Button></div>}
    </section>
  );
}

/**
 * Ajustes (spec 6) with the mockup's dialog shape: sections on the left, the chosen one on the
 * right, «×» to go back. It is a page, not a layer over another one: underneath, Te toca's keys (A
 * permite) would still act. Estado is its own page, linked at the bottom with its warnings.
 */
export function Settings() {
  return route.value === 'status' ? <Status /> : <SettingsPanel />;
}

function SettingsPanel() {
  const tr = t.value;
  const id = routeId.value ?? '';
  const section = sectionFor(id);
  const warnings = warningCount();
  const close = () => { if (history.length > 1) history.back(); else go('your-turn'); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !overlayOpen()) close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const group = sectionGroup(section);
  const tabs = groupSections(group);
  // Trazas is a technical setting in Oficina: its section appears only when it is on.
  useEffect(() => { if (!technicalOn()) void api.tracing.view().then((v) => { tracingEnabled.value = v.on; }, () => {}); }, []);
  // On the desk the group menu is there; the picker is only for the phone, and so is its row.
  const narrow = useMedia(NARROW_QUERY);
  return (
    <Page
      class="st-page ds-ui"
      width="wide"
      title={tr(groupLabel(group))}
      actions={<IconButton icon="close" label={tr('settings.close')} onClick={close} />}
      tools={narrow ? <SettingsMobilePicker section={section} warnings={warnings} /> : undefined}
    >
      <Sheet padded={false} elevated={false}>
        <div class="st-layout">
          <SettingsMenu section={section} warnings={warnings} />
          <div
            class="st-body"
            id={tabs.length > 1 ? `st-panel-${section}` : undefined}
            role={tabs.length > 1 ? 'tabpanel' : undefined}
            aria-labelledby={tabs.length > 1 ? `st-tab-${section}` : undefined}
          >
            <SettingsTabs section={section} />
            {section === 'models' && <ModelsSection />}
            {section === 'levels' && <LevelsSection />}
            {section === 'providers' && <ProvidersSection entry={routeRest.value === 'key' ? 'key' : undefined} />}
            {section === 'connectors' && <ConnectorsSection />}
            {section === 'permissions' && <PermissionsSection />}
            {section === 'modules' && <ModulesSection />}
            {section === 'network' && <NetworkSection />}
            {section === 'mail' && <MailSettingsSection />}
            {section === 'coordination' && <Coordination />}
            {section === 'notifications' && <Notifications />}
            {section === 'cleanup' && <Cleanup />}
            {section === 'trash' && <TrashList />}
            {section === 'history' && <HistorySettings />}
            {section === 'backup' && <BackupSection />}
            {section === 'tracing' && <TracingSection />}
            {section === 'appearance' && <><Appearance /><RecentHours /></>}
            {section === 'shortcuts' && <ShortcutsSection />}
            {section === 'folders' && <Folders />}
            {section === 'connectedFolders' && <ConnectedFoldersSection />}
            {section === 'trust' && <FolderTrustSection />}
            {section === 'firstSteps' && <FirstStepsGuide />}
            {section === 'demo' && <DemoProjectCard place="settings" />}
            {section === 'server' && <ServerSection />}
            {section === 'about' && <About />}
          </div>
        </div>
      </Sheet>
    </Page>
  );
}
