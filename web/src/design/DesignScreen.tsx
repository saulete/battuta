import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { SkinId } from '../../../src/shared/api.ts';
import { appState, t } from '../store.ts';
import { pageTheme, resolveActiveSkin, saveUiPrefs } from '../ui-prefs.ts';
import { LAYOUT, computeWorkspaceColumns } from './layout.ts';
import { DesignIcon } from './Icon.tsx';
import { DesignScale } from './DesignScale.tsx';
import { DesignPage } from './DesignPage.tsx';
import { DesignEmptyNotice } from './DesignEmptyNotice.tsx';
import { DesignDialog } from './DesignDialog.tsx';
import { DesignField } from './DesignField.tsx';
import { DesignFold } from './DesignFold.tsx';
import { DesignEmptyPane } from './DesignEmptyPane.tsx';
import { DesignIcons } from './DesignIcons.tsx';
import { DesignListDetail } from './DesignListDetail.tsx';
import { DesignTree } from './DesignTree.tsx';
import { DesignCharts } from './DesignCharts.tsx';
import { DesignStory } from './DesignStory.tsx';
import { PeerMessage } from '../components/chat/index.ts';
import {
  ActionMenu,
  BannerBar,
  Button,
  CanvasBar,
  DeliverableCard,
  DetailHeader,
  FilterChip,
  FilterPopover,
  IconButton,
  InlineAskCard,
  ListRow,
  OverlayDrawer,
  PageTabs,
  PaperSheet,
  PopoverMenu,
  ProjectAvatar,
  ReadingBody,
  SegmentedControl,
  Sheet,
  StatusBadge,
  PillToggle,
  PillMenu,
  AiIcon,
  TopbarIndicator,
  TypeLabel,
  WorkTabs,
} from './primitives.tsx';

const LAYER1_TOKENS = [
  { name: '--brand-accent', css: 'var(--brand-accent)' },
  { name: '--brand-accent-ink', css: 'var(--brand-accent-ink)' },
  { name: '--brand-canvas', css: 'var(--brand-canvas)' },
  { name: '--brand-chrome', css: 'var(--brand-chrome)' },
  { name: '--brand-surface', css: 'var(--brand-surface)' },
  { name: '--brand-ink', css: 'var(--brand-ink)' },
] as const;

const LAYER2_TOKENS = [
  { name: '--s-soft', css: 'var(--s-soft)' },
  { name: '--s-hover', css: 'var(--s-hover)' },
  { name: '--s-accent-soft', css: 'var(--s-accent-soft)' },
  { name: '--s-accent-border', css: 'var(--s-accent-border)' },
  { name: '--s-border', css: 'var(--s-border)' },
  { name: '--s-border-strong', css: 'var(--s-border-strong)' },
  { name: '--s-amber', css: 'var(--s-amber)' },
  { name: '--s-amber-soft', css: 'var(--s-amber-soft)' },
  { name: '--s-green', css: 'var(--s-green)' },
  { name: '--s-green-soft', css: 'var(--s-green-soft)' },
  { name: '--s-red', css: 'var(--s-red)' },
  { name: '--s-red-soft', css: 'var(--s-red-soft)' },
  { name: '--s-code-bg', css: 'var(--s-code-bg)' },
  { name: '--s-desk', css: 'var(--s-desk)' },
  { name: '--s-sheet', css: 'var(--s-sheet)' },
  { name: '--s-sheet-border', css: 'var(--s-sheet-border)' },
] as const;

/** Live interactive catalog of the 2-layer design system, geometry contract, typography, icons, and 10 primitives. */
export function DesignScreen(): VNode {
  const tr = t.value;
  const active = resolveActiveSkin(appState.value);
  const [previewSkin, setPreviewSkin] = useState<SkinId>(active.skin);
  const [previewTheme, setPreviewTheme] = useState<'light' | 'dark'>(pageTheme);
  const [expanded, setExpanded] = useState(false);
  const [workOpen, setWorkOpen] = useState(false);
  const [workFull, setWorkFull] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [pillOpen, setPillOpen] = useState<'' | 'plain' | 'amber'>('');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [seg, setSeg] = useState<'all' | 'new' | 'routines'>('all');
  const [sampleKind, setSampleKind] = useState<'all' | 'docs'>('docs');
  const [navTab, setNavTab] = useState<'summary' | 'sessions' | 'files'>('summary');
  const [workTab, setWorkTab] = useState<'document' | 'files' | 'history'>('document');
  const [canvasTab, setCanvasTab] = useState<'vista' | 'runs' | 'edit'>('vista');

  const effectiveSkin = active.locked ? active.skin : previewSkin;
  const cols = computeWorkspaceColumns({
    workPanel: workOpen ? 'document' : null,
    workFullscreen: workFull,
    isMobile: false,
  });

  const chooseSkin = (skin: SkinId) => {
    if (active.locked) return;
    setPreviewSkin(skin);
    if (appState.value) saveUiPrefs({ skin: { id: skin } });
  };

  return (
    <div class="design-screen" data-skin={effectiveSkin} data-theme={previewTheme}>
      <div class="design-wrap">
        <header class="design-head">
          <div>
            <h1 class="ds-title">{tr('design.title')}</h1>
            <p class="ds-meta">{tr('design.subtitle')}</p>
          </div>
          <div class="design-controls">
            <SegmentedControl
              label={tr('design.skinLabel')}
              value={effectiveSkin}
              onChange={chooseSkin}
              options={[
                { value: 'warm', label: tr('design.skins.warm'), disabled: active.locked && active.skin !== 'warm' },
                { value: 'corp', label: tr('design.skins.corp'), disabled: active.locked && active.skin !== 'corp' },
                { value: 'terra', label: tr('design.skins.terra'), disabled: active.locked && active.skin !== 'terra' },
              ]}
            />
            <SegmentedControl
              label={tr('design.themeLabel')}
              value={previewTheme}
              onChange={setPreviewTheme}
              options={[
                { value: 'light', label: tr('design.themes.light'), icon: 'sun' },
                { value: 'dark', label: tr('design.themes.dark'), icon: 'moon' },
              ]}
            />
          </div>
        </header>

        {active.locked ? (
          <BannerBar tone="accent" icon="lock">
            {tr('design.lockedNotice', { skin: tr(`design.skins.${active.skin}` as 'design.skins.warm') })}
          </BannerBar>
        ) : null}

        <DesignPage />
        <DesignEmptyNotice />
        <DesignDialog />
        <DesignField />

        <div class="design-grid-2">
          <Sheet title={tr('design.layer1Title')} subtitle={tr('design.layer1Sub')}>
            <div class="design-swatches">
              {LAYER1_TOKENS.map((tok) => (
                <div key={tok.name} class="design-swatch">
                  <span class="design-swatch-chip" style={{ background: tok.css }} />
                  <div class="design-swatch-meta">
                    <code class="ds-mono ds-meta">{tok.name}</code>
                  </div>
                </div>
              ))}
              <div class="design-swatch">
                <span class="design-swatch-chip" style={{ background: 'var(--s-accent-soft)', borderRadius: 'var(--brand-radius)' }} />
                <div class="design-swatch-meta">
                  <code class="ds-mono ds-meta">{'--brand-radius'}</code>
                </div>
              </div>
              <div class="design-swatch">
                <span class="design-swatch-chip" style={{ background: 'var(--brand-surface)' }} />
                <div class="design-swatch-meta">
                  <code class="ds-mono ds-meta">{'--brand-font-sans'}</code>
                </div>
              </div>
            </div>
          </Sheet>

          <Sheet title={tr('design.layer2Title')} subtitle={tr('design.layer2Sub')}>
            <div class="design-swatches">
              {LAYER2_TOKENS.map((tok) => (
                <div key={tok.name} class="design-swatch">
                  <span class="design-swatch-chip" style={{ background: tok.css }} />
                  <div class="design-swatch-meta">
                    <code class="ds-mono ds-meta">{tok.name}</code>
                  </div>
                </div>
              ))}
            </div>
          </Sheet>
        </div>

        <Sheet
          title={tr('design.geometryTitle')}
          subtitle={tr('design.geometrySub')}
          actions={
            <div class="design-row-wrap">
              <Button size="sm" variant={workOpen ? 'primary' : 'secondary'} onClick={() => setWorkOpen((v) => !v)}>
                {workOpen ? tr('design.geometryCloseWork') : tr('design.geometryOpenWork')}
              </Button>
              {workOpen ? (
                <Button size="sm" active={workFull} icon={workFull ? 'shrink' : 'expand'} onClick={() => setWorkFull((v) => !v)}>
                  {tr('design.geometryFull')}
                </Button>
              ) : null}
            </div>
          }
        >
          <div class="design-stack">
            <div class="design-row-wrap ds-meta ds-num">
              <span>{`${tr('design.geoTopbar')}: ${LAYOUT.topbarH}px`}</span>
              <span>{`${tr('design.geoRail')}: ${LAYOUT.railFolded}px / ${LAYOUT.railExpanded}px`}</span>
              <span>{`${tr('design.geoInbox')}: ${LAYOUT.inboxW}px`}</span>
              <span>{`${tr('design.geoSplit')}: ${LAYOUT.workPct}% / ${LAYOUT.chatPct}% (${LAYOUT.chatMin}–${LAYOUT.chatMax}px)`}</span>
              <span>{`${tr('design.geoMobile')}: <${LAYOUT.mobileBp}px`}</span>
            </div>
            <div class="design-geo-bar ds-num">
              <div class="design-geo-col" style={{ width: `${LAYOUT.railFolded}px`, flex: 'none' }}>{`${LAYOUT.railFolded}px`}</div>
              {cols.showInbox ? <div class="design-geo-col" style={{ width: `${LAYOUT.inboxW}px`, flex: 'none' }}>{`${tr('design.colInbox')} (${LAYOUT.inboxW}px)`}</div> : null}
              {cols.showWork ? <div class="design-geo-col" style={{ flex: cols.workFull ? '1' : `${LAYOUT.workPct} 1 0` }}>{`${tr('design.colWork')} (${cols.workFull ? 100 : LAYOUT.workPct}%)`}</div> : null}
              {cols.showChat ? <div class="design-geo-col" style={{ flex: `${LAYOUT.chatPct} 1 0` }}>{`${tr('design.colChat')} (${LAYOUT.chatPct}%)`}</div> : null}
            </div>
          </div>
        </Sheet>

        <DesignScale key={`${effectiveSkin}-${previewTheme}`} />

        <DesignFold />

        <Sheet title={tr('design.sheetTitle')} subtitle={tr('design.sheetSub')}>
          <div class="design-stack">
            <div class="design-row-wrap">
              <IconButton icon="download" label={tr('design.iconDownload')} onClick={() => {}} />
              <IconButton icon="printer" label={tr('design.iconPrint')} onClick={() => {}} size="sm" />
              <IconButton icon="external" label={tr('design.iconOpen')} onClick={() => {}} />
              <IconButton icon={expanded ? 'shrink' : 'expand'} label={tr('design.iconExpand')} pressed={expanded} onClick={() => setExpanded((v) => !v)} />
              <IconButton icon="pencil" ai label={tr('deliverables.askChange')} onClick={() => {}} />
              <IconButton icon="chat" label={tr('deliverables.openChatRight')} onClick={() => {}} />
              {/* «···» in groups, the dangerous one last (the reader's bar). */}
              <ActionMenu
                label={tr('reader.more')}
                items={[
                  { label: tr('deliverables.askChange'), icon: 'pencil', ai: true, onClick: () => {} },
                  { label: tr('design.iconPrint'), icon: 'printer', onClick: () => {} },
                  { label: tr('design.iconOpen'), icon: 'external', onClick: () => {} },
                  { label: tr('deliverables.remove'), icon: 'trash', danger: true, sep: true, onClick: () => {} },
                ]}
              />
            </div>
            <PaperSheet class="design-desk">
              <ReadingBody>
                <h2>{tr('design.docTitle')}</h2>
                <p>{tr('design.docIntro')}</p>
                <h3>{tr('design.docHeading')}</h3>
                <p>{tr('design.docBody')}</p>
                <ul>
                  <li>{tr('design.docItem1')}</li>
                  <li>{tr('design.docItem2')}</li>
                </ul>
                <blockquote>{tr('design.docQuote')}</blockquote>
                <h3>{tr('design.docCostHeading')}</h3>
                <table>
                  <thead>
                    <tr><th scope="col">{tr('design.docColItem')}</th><th scope="col">{tr('design.docColCost')}</th></tr>
                  </thead>
                  <tbody>
                    <tr><td>{tr('design.docRow1')}</td><td>{tr('design.docRow1Cost')}</td></tr>
                    <tr><td>{tr('design.docRow2')}</td><td>{tr('design.docRow2Cost')}</td></tr>
                  </tbody>
                </table>
                <p>{tr('design.docSource')} <code>{tr('design.docFile')}</code></p>
              </ReadingBody>
            </PaperSheet>
          </div>
        </Sheet>

        {/* The bar on top of a canvas: the session's (one row) and a piece's (title above, tabs under). */}
        <Sheet title={tr('design.canvasTitle')} subtitle={tr('design.canvasSub')}>
          <div class="design-stack">
            <div class="design-canvas-demo">
              <CanvasBar
                label={tr('design.canvasSessionLabel')}
                start={<IconButton icon="menu" label={tr('shell.backToInbox')} onClick={() => {}} />}
                tabs={
                  <WorkTabs
                    label={tr('shell.workspaceTabs')}
                    active={workTab}
                    onSelect={setWorkTab}
                    tabs={[
                      { id: 'document', label: tr('tabs.document'), icon: 'file', badge: 1 },
                      { id: 'files', label: tr('tabs.files'), icon: 'folder' },
                      { id: 'history', label: tr('tabs.history'), icon: 'clock', badge: 2 },
                    ]}
                  />
                }
                end={
                  <>
                    <IconButton icon="expand" label={tr('design.geometryFull')} onClick={() => {}} />
                    <IconButton icon="close" label={tr('shell.closeWorkPanel')} onClick={() => {}} />
                  </>
                }
              />
            </div>
            <div class="design-canvas-demo">
              <CanvasBar
                label={tr('design.canvasPieceLabel')}
                rows="two"
                start={
                  <DetailHeader
                    title={tr('design.sampleRowTitle')}
                    meta={<TypeLabel>{tr('inbox.type.routine')}</TypeLabel>}
                  />
                }
                end={
                  <>
                    <Button variant="primary" size="sm" icon="play">{tr('design.mdRun')}</Button>
                    <ActionMenu
                      label={tr('reader.more')}
                      items={[
                        { label: tr('deliverables.askChange'), icon: 'pencil', ai: true, onClick: () => {} },
                        { label: tr('life.delete'), icon: 'trash', danger: true, sep: true, onClick: () => {} },
                      ]}
                    />
                  </>
                }
                tabs={
                  <PageTabs
                    label={tr('design.canvasTabsLabel')}
                    value={canvasTab}
                    onChange={(v) => setCanvasTab(v as 'vista' | 'runs' | 'edit')}
                    options={[
                      { value: 'vista', label: tr('design.canvasVista') },
                      { value: 'runs', label: tr('design.canvasRuns'), count: 3 },
                      { value: 'edit', label: tr('design.canvasEdit') },
                    ]}
                  />
                }
              />
            </div>
          </div>
        </Sheet>

        {/* The AI rule: the accent and the ✦ for what asks the AI for something or opens the Asistente. */}
        <Sheet title={tr('design.aiTitle')} subtitle={tr('design.aiRule')}>
          <div class="design-row-wrap">
            <Button size="sm" ai icon="pencil">{tr('deliverables.askChange')}</Button>
            <Button variant="primary" size="sm" ai>{tr('recipes.new')}</Button>
            <IconButton icon="pencil" ai label={tr('deliverables.askChange')} onClick={() => {}} />
            <Button variant="primary" size="sm" icon="plus" ai>{tr('rail.newSession')}</Button>
            <Button variant="primary" size="sm" ai iconRight="arrow-right">{tr('composer.create')}</Button>
          </div>
        </Sheet>

        {/* The rule of «···» menus: one line per option, in groups named by their caption (MenuGroup); what needs saying, in its tooltip. */}
        <Sheet title={tr('design.menuTitle')} subtitle={tr('design.menuRule')}>
          <div class="design-row-wrap" data-design-menu-rule="">
            <ActionMenu
              label={tr('reader.more')}
              items={[
                { label: tr('life.rename'), icon: 'pencil', heading: tr('session.menuGroup.this'), onClick: () => {} },
                { label: tr('session.automatePropose'), ai: true, tip: tr('session.automateProposeNote'), onClick: () => {} },
                { label: tr('life.delete'), icon: 'trash', danger: true, sep: true, disabled: true, tip: tr('life.onlyClosedHint'), onClick: () => {} },
              ]}
            />
          </div>
        </Sheet>

        <Sheet title={tr('design.primitivesTitle')} subtitle={tr('design.primitivesSub')}>
          <div class="design-stack">
            <div class="design-row-wrap">
              <Button variant="primary" icon="plus">{tr('design.samplePrimary')}</Button>
              <Button variant="secondary" icon="sparkles">{tr('design.sampleSecondary')}</Button>
              <Button variant="ghost" icon="settings">{tr('design.sampleGhost')}</Button>
              <Button variant="danger" icon="stop">{tr('design.sampleDanger')}</Button>
              <Button variant="link">{tr('design.sampleFiltersClear')}</Button>
              <Button wrap class="design-wrap-sample">{tr('design.sampleWrap')}</Button>
              <div class="design-on-dark" data-design-on-dark>
                <Button variant="on-dark" size="sm">{tr('ask.undo')}</Button>
                <IconButton icon="close" label={tr('toast.close')} variant="on-dark" size="sm" onClick={() => {}} />
              </div>
              <PopoverMenu
                open={menuOpen}
                onClose={() => setMenuOpen(false)}
                label={tr('design.sampleMenu')}
                trigger={
                  <Button iconRight="chevron-down" ariaExpanded={menuOpen} ariaHaspopup="menu" onClick={() => setMenuOpen((v) => !v)}>
                    {tr('design.sampleMenu')}
                  </Button>
                }
              >
                <button type="button" role="menuitem" class="ds-btn ds-btn--ghost" onClick={() => setMenuOpen(false)}>
                  {tr('design.sampleMenuItem1')}
                </button>
                <button type="button" role="menuitem" class="ds-btn ds-btn--ghost" onClick={() => setMenuOpen(false)}>
                  {tr('design.sampleMenuItem2')}
                </button>
              </PopoverMenu>
              <Button icon="menu" onClick={() => setDrawerOpen(true)}>{tr('design.sampleDrawerBtn')}</Button>
              <FilterPopover
                label={tr('design.sampleFilters')}
                count={sampleKind === 'docs' ? 1 : 0}
                clearLabel={tr('design.sampleFiltersClear')}
                closeLabel={tr('design.sampleFiltersClose')}
                align="left"
                onClear={() => setSampleKind('all')}
              >
                <fieldset class="ds-filter-group">
                  <legend>{tr('design.sampleFiltersType')}</legend>
                  <label class="ds-filter-option">
                    <input type="radio" name="design-kind" checked={sampleKind === 'all'} onChange={() => setSampleKind('all')} />
                    <span>{tr('design.segAll')}</span>
                  </label>
                  <label class="ds-filter-option">
                    <input type="radio" name="design-kind" checked={sampleKind === 'docs'} onChange={() => setSampleKind('docs')} />
                    <span>{tr('design.sampleChip')}</span>
                  </label>
                </fieldset>
              </FilterPopover>
              {sampleKind === 'docs' ? (
                <FilterChip
                  label={tr('design.sampleChip')}
                  removeLabel={tr('design.sampleChipRemove')}
                  onRemove={() => setSampleKind('all')}
                />
              ) : null}
            </div>

            <div class="design-row-wrap">
              <StatusBadge tone="amber" dot>{tr('design.badgeAmber')}</StatusBadge>
              <StatusBadge tone="green" dot pulse>{tr('design.badgeGreen')}</StatusBadge>
              <StatusBadge tone="red" icon="alert">{tr('design.badgeRed')}</StatusBadge>
              <StatusBadge tone="accent" icon="sparkles">{tr('design.badgeAccent')}</StatusBadge>
              <PillToggle expanded={pillOpen === 'plain'} controls="design-pill-list" onClick={() => setPillOpen((v) => (v === 'plain' ? '' : 'plain'))}>
                {tr('design.samplePill')}
              </PillToggle>
              <PillMenu
                label={tr('design.samplePillAmber')}
                pill={tr('design.samplePillAmber')}
                tone="amber"
                dot
                role="dialog"
                open={pillOpen === 'amber'}
                onToggle={(o) => setPillOpen(o ? 'amber' : '')}
              >
                <button type="button" class="ds-menu-item ds-menu-item--ai" onClick={() => setPillOpen('')}>
                  <AiIcon size={14} />
                  <span>{tr('design.sampleMenuItem1')}</span>
                </button>
                <button type="button" class="ds-menu-item" onClick={() => setPillOpen('')}>{tr('design.sampleMenuItem2')}</button>
                <p class="ds-meta">{tr('design.samplePillMenu')}</p>
              </PillMenu>
              <SegmentedControl
                label={tr('design.sampleSegLabel')}
                value={seg}
                onChange={setSeg}
                options={[
                  { value: 'all', label: tr('design.segAll'), count: 12 },
                  { value: 'new', label: tr('design.segNew'), count: 3 },
                  { value: 'routines', label: tr('design.segRoutines') },
                ]}
              />
            </div>
            {pillOpen === 'plain' ? <p id="design-pill-list" class="ds-meta">{tr('design.samplePillList')}</p> : null}
            {/* «Entre sesiones» (--s-peer, --s-peer-soft): a message from another session, folded. */}
            <PeerMessage
              item={{ kind: 'user', id: 'design-peer', text: tr('design.samplePeerText'), origin: 'peer', fromName: tr('design.samplePeerName'), pending: false, at: new Date(2026, 10, 28, 14, 32).getTime() }}
              cwd=""
              sessionId="design"
            />

            <BannerBar tone="amber" icon="bell" action={<Button size="sm">{tr('design.sampleBannerAct')}</Button>}>
              {tr('design.sampleBanner')}
            </BannerBar>

            <Sheet padded={false} elevated={false}>
              <ListRow
                selected
                unread
                leading={<DesignIcon name="chat" size={16} />}
                title={tr('design.sampleRowTitle')}
                subtitle={tr('design.sampleRowSub')}
                badge={<StatusBadge tone="amber" dot>{tr('design.badgeAmber')}</StatusBadge>}
                meta="2 min"
              />
              <ListRow
                dot="green"
                leading={<DesignIcon name="deliverables" size={16} />}
                title={tr('design.sampleRowTitle2')}
                subtitle={tr('design.sampleRowSub2')}
                meta="14 min"
              />
            </Sheet>

            <div class="design-grid-2">
              <InlineAskCard
                tone="amber"
                icon="shield"
                title={tr('design.sampleAskTitle')}
                actions={
                  <>
                    <Button variant="primary" size="sm">{tr('design.sampleAskAllow')}</Button>
                    <Button size="sm">{tr('design.sampleAskDeny')}</Button>
                  </>
                }
              >
                {tr('design.sampleAskBody')}
              </InlineAskCard>
              <DeliverableCard
                title={tr('design.sampleDelivTitle')}
                subtitle={tr('design.sampleDelivSub')}
                badge={<StatusBadge tone="green">{tr('design.badgeGreen')}</StatusBadge>}
                onOpen={() => {}}
              />
            </div>
          </div>
        </Sheet>

        <Sheet title={tr('design.navTitle')} subtitle={tr('design.navSub')}>
          <div class="design-stack">
            <PageTabs
              label={tr('tabs.workspace')}
              value={navTab}
              onChange={setNavTab}
              options={[
                { value: 'summary', label: tr('tabs.summary') },
                { value: 'sessions', label: tr('inbox.tabSessions'), count: 7 },
                { value: 'files', label: tr('tabs.files'), count: 8 },
              ]}
            />
            <div class="design-row-wrap">
              <WorkTabs
                label={tr('shell.workspaceTabs')}
                active={workTab}
                onSelect={setWorkTab}
                tabs={[
                  { id: 'document', label: tr('tabs.document'), icon: 'file', badge: 1 },
                  { id: 'files', label: tr('tabs.files'), icon: 'folder' },
                  { id: 'history', label: tr('tabs.history'), icon: 'clock', badge: 2 },
                ]}
              />
            </div>
            <div class="design-row-wrap">
              <TopbarIndicator icon="bell" count={3} ariaLabel={tr('rail.yourTurn')} />
              <TopbarIndicator tone="surface" statusDot label={`1 ${tr('shell.runningShort')}`} ariaLabel={tr('rail.running')} />
              <TopbarIndicator icon="usage" value="24%" ariaLabel={tr('rail.usage')} />
              <TopbarIndicator icon="usage" value="84%" level="warn" ariaLabel={tr('rail.usageLimit', { pct: 84 })} />
              <TopbarIndicator icon="usage" value="100%" level="limit" ariaLabel={tr('rail.usageFull')} />
              <TopbarIndicator tone="accent" icon="sparkles" label={tr('shell.assistant')} kbd="⌘J" ariaLabel={tr('shell.assistant')} />
              <TopbarIndicator icon="settings" marker ariaLabel={tr('shell.accountMenu')} />
              <TopbarIndicator
                icon="settings"
                count={2}
                marker
                ariaLabel={`${tr('shell.accountMenu')} · ${tr('shell.warningsN', { n: 2 })} · ${tr('rail.newVersionRow')}`}
              />
            </div>
            <div class="design-row-wrap">
              <ProjectAvatar name="Battuta" dot="accent" />
              <ProjectAvatar name="Acme Store" dot="amber" />
              <ProjectAvatar name="Mi Espacio" space icon="home" />
              <TypeLabel tone="accent">{tr('inbox.action.answer')}</TypeLabel>
              <TypeLabel tone="amber">{tr('inbox.action.decide')}</TypeLabel>
              <TypeLabel tone="green">{tr('inbox.action.look')}</TypeLabel>
              <TypeLabel tone="red">{tr('inbox.action.fix')}</TypeLabel>
              <TypeLabel tone="muted">{tr('inbox.type.routine')}</TypeLabel>
            </div>
            <Sheet padded={false} elevated={false}>
              <ListRow
                selected
                leading={<DesignIcon name="chat" size={16} />}
                title={tr('design.sampleRowTitle')}
                subtitle={tr('design.sampleRowSub')}
                trailing={
                  <span class="bt-inbox-side">
                    <TypeLabel tone="green">{tr('inbox.action.look')}</TypeLabel>
                    <span class="ds-meta ds-num">{tr('design.sampleTime2')}</span>
                  </span>
                }
              />
              <ListRow
                leading={<DesignIcon name="deliverables" size={16} />}
                title={tr('design.sampleRowTitle2')}
                subtitle={tr('design.sampleRowSub2')}
                trailing={
                  <span class="bt-inbox-side">
                    <TypeLabel tone="accent">{tr('inbox.action.answer')}</TypeLabel>
                    <span class="ds-meta ds-num">{tr('design.sampleTime14')}</span>
                  </span>
                }
              />
            </Sheet>
          </div>
        </Sheet>

        <DesignListDetail />
        <DesignCharts />
        <DesignStory />
        <DesignTree />

        {/* The detail with nothing chosen, the same in Bandeja, Entregables and Automatizar. */}
        <DesignEmptyPane />

        <DesignIcons />

        <OverlayDrawer
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          title={tr('design.sampleDrawerTitle')}
          closeLabel={tr('life.cancel')}
        >
          <p class="ds-ui">{tr('design.sampleDrawerBody')}</p>
        </OverlayDrawer>
      </div>
    </div>
  );
}
