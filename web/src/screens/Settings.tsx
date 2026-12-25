import type { VNode } from 'preact';
import { useEffect } from 'preact/hooks';
import { overlayOpen } from '../overlay.ts';
import { t, appState, routeId, route, routeRest, go } from '../store.ts';
import { api } from '../api.ts';
import { Button, IconButton, Page, Sheet, useMedia } from '../design/primitives.tsx';
import { NARROW_QUERY } from '../design/layout.ts';
import { Status } from './Status.tsx';
import { Coordination } from './SettingsCoordination.tsx';
import { warningCount } from '../warnings.ts';
import { ModelsMoreSection, ModelsSection, ProviderListSection, ProvidersMoreSection, ProvidersSection } from './SettingsModels.tsx';
import { PermissionsMoreSection, PermissionsSection } from './SettingsPermissions.tsx';
import { LevelsSection } from './SettingsLevels.tsx';
import { ServerSection } from './SettingsServer.tsx';
import { SelfUpdateBlock } from './SettingsUpdate.tsx';
import { ReleaseBlock } from './SettingsRelease.tsx';
import { askClose, canClose } from '../close.ts';
import { ModulesSection } from './Modules.tsx';
import { NetworkSection } from './SettingsNetwork.tsx';
import { MailSettingsSection } from './SettingsMail.tsx';
import { MailRulesSection } from './settings-mail-rules.tsx';
import { MailFiltersSection, MailLimitsSection, MailTagsSection } from './settings-mail-limits.tsx';
import { HistorySettings } from '../panels/HistoryPanel.tsx';
import { BackupSection } from './BackupSettings.tsx';
import { BackupMoreSection } from './BackupMore.tsx';
import { TracingSection } from './SettingsTracing.tsx';
import { ShortcutsSection } from './SettingsShortcuts.tsx';
import { ConnectedFoldersSection } from './SettingsFolders.tsx';
import { ConnectorsSection } from './SettingsConnectors.tsx';
import { FolderTrustSection } from './SettingsTrust.tsx';
import { SourceLink } from './SettingsSource.tsx';
import { FirstStepsGuide } from '../first-steps/index.ts';
import { DemoProjectCard } from '../components/DemoProjectCard.tsx';
import { Appearance, AppearanceMore, DevTools, Notifications } from './settings-look.tsx';
import { Cleanup, Folders, TrashList } from './settings-data.tsx';
import { AdvancedOf, AdvancedSection } from './SettingsAdvanced.tsx';
import { useGoTo, useKeepPlace } from './settings-find.ts';
import { forgetSearch } from './SettingsSearch.tsx';
import { THEMES, pageSections, sectionEntry, sectionFor, tracingEnabled, PAGES, type Section, type Theme } from './settings-sections.ts';
import { technicalOn } from '../modules.ts';
import { SettingsMenu, SettingsMobilePicker } from './SettingsNav.tsx';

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

/** What each section shows. */
const CONTENT: Record<Section, () => VNode | null> = {
  providers: () => <ProvidersSection entry={routeRest.value === 'key' ? 'key' : undefined} />,
  models: () => <ModelsSection />,
  providerKeys: () => <ProviderListSection />,
  mail: () => <MailSettingsSection />,
  connectors: () => <ConnectorsSection />,
  appearance: () => <Appearance />,
  notifications: () => <Notifications />,
  devTools: () => <DevTools />,
  permissions: () => <PermissionsSection />,
  trust: () => <FolderTrustSection />,
  backup: () => <BackupSection />,
  trash: () => <TrashList />,
  server: () => <ServerSection />,
  about: () => <About />,
  firstSteps: () => <FirstStepsGuide />,
  demo: () => <DemoProjectCard place="settings" />,
  advanced: () => <AdvancedSection />,
  modules: () => <ModulesSection />,
  appearanceMore: () => <AppearanceMore />,
  shortcuts: () => <ShortcutsSection />,
  levels: () => <LevelsSection />,
  modelsMore: () => <ModelsMoreSection />,
  providersMore: () => <ProvidersMoreSection />,
  coordination: () => <Coordination />,
  mailRules: () => <MailRulesSection />,
  mailTags: () => <MailTagsSection />,
  mailFilters: () => <MailFiltersSection />,
  mailLimits: () => <MailLimitsSection />,
  permissionsMore: () => <PermissionsMoreSection />,
  network: () => <NetworkSection />,
  history: () => <HistorySettings />,
  backupMore: () => <BackupMoreSection />,
  cleanup: () => <Cleanup />,
  folders: () => <Folders />,
  connectedFolders: () => <ConnectedFoldersSection />,
  tracing: () => <TracingSection />,
};

/**
 * Ajustes (spec 6) with the mockup's dialog shape: the menu on the left, the chosen page on the
 * right, «×» to go back. It is a page, not a layer over another one: underneath, Te toca's keys (A
 * permite) would still act. Estado is its own page, linked at the bottom with its warnings.
 */
export function Settings() {
  return route.value === 'status' ? <Status /> : <SettingsPanel />;
}

function SettingsPanel() {
  const tr = t.value;
  const section = sectionFor(routeId.value ?? '');
  const entry = sectionEntry(section);
  const warnings = warningCount();
  const close = () => { if (history.length > 1) history.back(); else go('your-turn'); };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented && !overlayOpen()) close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => forgetSearch, []);
  // Trazas is a technical setting in Oficina: its section appears only when it is on.
  useEffect(() => { if (!technicalOn()) void api.tracing.view().then((v) => { tracingEnabled.value = v.on; }, () => {}); }, []);
  // On the desk the menu is there; the picker is only for the phone, and so is its row.
  const narrow = useMedia(NARROW_QUERY);
  // Inside «Avanzado» each section is a page of its own; a page of the menu has all of its own.
  const inner = entry.page === 'advanced';
  const blocks = inner ? [entry] : pageSections(entry.page);
  const theme = (THEMES as readonly string[]).includes(entry.page) ? entry.page as Theme : null;
  useKeepPlace(section);
  useGoTo(section, blocks[0]?.id === section);
  return (
    <Page
      class="st-page ds-ui"
      width="wide"
      title={tr(inner ? entry.label : PAGES.find((p) => p.id === entry.page)!.label)}
      back={inner && section !== 'advanced' ? { label: tr('settings.advanced'), href: '#/settings/advanced' } : undefined}
      actions={<IconButton icon="close" label={tr('settings.close')} onClick={close} />}
      tools={narrow ? <SettingsMobilePicker section={section} warnings={warnings} /> : undefined}
    >
      <Sheet padded={false} elevated={false}>
        <div class="st-layout">
          <SettingsMenu section={section} warnings={warnings} />
          <div class="st-body" id="st-body" key={entry.page === 'advanced' ? section : entry.page}>
            {blocks.map((s) => (
              <div key={s.id} id={`st-${s.id}`} class="st-block" data-block={s.id}>
                {!inner && !s.ownTitle && <h2 id={`st-${s.id}-title`} class="st-block-title" tabIndex={-1}>{tr(s.label)}</h2>}
                {CONTENT[s.id]()}
              </div>
            ))}
            {theme && <AdvancedOf theme={theme} />}
          </div>
        </div>
      </Sheet>
    </Page>
  );
}
