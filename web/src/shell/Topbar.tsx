import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { AskView, SessionSummary, Theme } from '../../../src/shared/api.ts';
import type { LimitView, UsageView } from '../../../src/shared/usage.ts';
import type { Key, Lang } from '../../../src/shared/i18n/t.ts';
import { MARK_SVG } from '../../../src/shared/mark.ts';
import { api } from '../api.ts';
import { askClose, canClose } from '../close.ts';
import { attention } from '../attention.ts';
import { askPhrase } from '../components/AskCard.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { Button, PopoverMenu, SegmentedControl, StatusBadge, TopbarIndicator } from '../design/primitives.tsx';
import { doingText } from '../doing.ts';
import { ago, elapsed, money, toolLine } from '../format.ts';
import { releaseCardNow } from '../release.ts';
import { dayTime } from '../routines.ts';
import { warningCount } from '../warnings.ts';
import { onlyUnapplied, updateAvailable } from '../self-update.ts';
import {
  counts,
  projectName,
  runningSessions,
  sessions,
  shownExternal,
  trialSessions,
  turnOf,
} from '../sessions.ts';
import { appState, inboxHref, inboxOrigin, openSession, now, route, sessionOrigin, t } from '../store.ts';
import { showToast } from '../toast.ts';
import { standalone } from '../standalone.ts';
import { sanitizeBrandSvg } from '../brand-logo.ts';
import { shownLimits } from '../usage.ts';
import { guideUrl, interruptTurn, isMac, limitPercent, stopSessionTask } from './shell-helpers.ts';
import './shell.css';

type OpenMenu = 'turn' | 'running' | 'usage' | 'account' | null;

const THEME_LABEL_KEY: Record<Theme, Key> = {
  light: 'status.themes.light',
  dark: 'status.themes.dark',
  system: 'status.themes.system',
};

const LIMIT_TYPE_KEY: Record<string, Key> = {
  five_hour: 'usage.limitType.five_hour',
  seven_day: 'usage.limitType.seven_day',
  seven_day_opus: 'usage.limitType.seven_day_opus',
};

const LIMIT_STATUS_KEY: Record<LimitView['status'], Key> = {
  allowed: 'usage.limitStatus.allowed',
  allowed_warning: 'usage.limitStatus.allowed_warning',
  rejected: 'usage.limitStatus.rejected',
};


/**
 * Battuta's mark in the page: the tile in the style's accent and the B in its ink (tokens.css), so it
 * changes with the style (warm, corp, terra) and the mode, with the contrast each one sets. A brand's
 * own logo takes its place (`brand.logoSvg`).
 */
function DefaultBrandMark(): VNode {
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
      <rect
        x={MARK_SVG.tile.x}
        y={MARK_SVG.tile.y}
        width={MARK_SVG.tile.size}
        height={MARK_SVG.tile.size}
        rx={MARK_SVG.tile.radius}
        fill="var(--brand-accent)"
      />
      <path d={MARK_SVG.b} fill="var(--brand-accent-ink)" />
    </svg>
  );
}

function stoppedKindKey(s: SessionSummary, expired: boolean): Key {
  if (expired) return 'yourTurn.expired';
  const run = s.origin === 'routine';
  if (s.lastTurnDenied) return run ? 'card.kind.runDenied' : 'card.kind.denied';
  if (s.lastTurnRefused) return run ? 'card.kind.runRefused' : 'card.kind.refused';
  if (s.lastTurnOk === false) return run ? 'card.kind.runFailed' : 'card.kind.failed';
  return run ? 'card.kind.runDone' : 'card.kind.done';
}

function askTargetDetail(ask: AskView, cwd: string): string | null {
  const raw = toolLine({ name: ask.toolName, input: ask.input, toolCall: ask.toolCall }, cwd).trim();
  if (!raw) return null;
  return raw.length > 140 ? `${raw.slice(0, 137)}…` : raw;
}

/** Global 46px 3-zone top bar: brand/history left, palette search center, alerts/running/usage/assistant/account right. */
export function Topbar({ onOpenGuide, onOpenPalette }: { onOpenGuide: () => void; onOpenPalette: () => void }): VNode {
  const tr = t.value;
  const s = appState.value;
  const lang: Lang = s?.lang ?? 'es';
  const mac = isMac();

  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [todayUsage, setTodayUsage] = useState<UsageView | null>(null);
  const [answeringIds, setAnsweringIds] = useState<Record<string, boolean>>({});
  const answeringRef = useRef<Set<string>>(new Set());

  const closeMenu = () => setOpenMenu(null);
  const toggleMenu = (menu: Exclude<OpenMenu, null>) => setOpenMenu((cur) => (cur === menu ? null : menu));

  const brandName = s?.brand?.name || tr('app.name');
  const cleanLogo = s?.brand?.logoSvg ? sanitizeBrandSvg(s.brand.logoSvg) : '';

  // Running activity: Battuta running/starting/orphan sessions, busy external sessions, or live background tasks.
  const running = runningSessions();
  const busyExternal = shownExternal.value.filter((x) => x.status === 'busy');
  const openSessions = [...sessions.value, ...Object.values(trialSessions.value)];
  const taskOnlySessions = openSessions.filter(
    (item) => item.status === 'open' && item.tasks.length > 0 && !running.some((r) => r.id === item.id),
  );
  const runningList = [...running, ...taskOnlySessions];
  const activeCount = running.length + busyExternal.length + taskOnlySessions.length;
  // What waits (Te toca) opens in Sesiones with «‹ Te toca»; what works, in Sesiones with no origin (issues 189, 317).
  const openSessionTarget = (item: (typeof runningList)[number], fromTurn = false) => {
    closeMenu();
    if (item.automation?.role === 'trial' && item.automation.sessionId) {
      openSession(item.automation.sessionId, { tab: 'automate' });
    } else {
      // What works opens in Sesiones: no origin unless it is something of Te toca, which says `inbox`.
      openSession(item.id, { from: fromTurn ? (sessionOrigin.value?.kind === 'inbox' ? sessionOrigin.value : inboxOrigin()) : null });
    }
  };

  useEffect(() => {
    if (activeCount === 0 && openMenu === 'running') setOpenMenu(null);
  }, [activeCount, openMenu]);

  useEffect(() => {
    if (openMenu !== 'usage') return;
    let alive = true;
    void api.usage('today').then((view) => { if (alive) setTodayUsage(view); }, () => {});
    return () => { alive = false; };
  }, [openMenu]);

  const c = counts.value;
  const delegation = attention(sessions.value, now.value);
  // The bell lists what asks the person to act (spec 6): the sessions' rows by name, the rest as a number.
  const popCards = turnOf(null).waiting.flatMap((w) => (w.kind === 'card' ? [w.card] : [])).slice(0, 6);
  const popRest = c.yourTurn - popCards.length;
  const answerPermission = async (sessionId: string, askId: string) => {
    if (answeringRef.current.has(askId)) return;
    answeringRef.current.add(askId);
    setAnsweringIds((prev) => ({ ...prev, [askId]: true }));
    try {
      await api.answer(sessionId, askId, { kind: 'permission', decision: 'allow' });
    } catch {
      showToast(tr('ask.failed'));
    } finally {
      answeringRef.current.delete(askId);
      setAnsweringIds((prev) => {
        const { [askId]: _done, ...rest } = prev;
        return rest;
      });
    }
  };
  const fiveHour = shownLimits.value.find((l) => l.type === 'five_hour');
  const fiveHourPct = limitPercent(fiveHour?.utilization);
  // The 5-hour limit: amber from 80 %, and a «!» once it is reached.
  const usageFull = fiveHour?.status === 'rejected' || (fiveHourPct !== null && fiveHourPct >= 100);
  const usageLevel = usageFull ? 'limit' : fiveHourPct !== null && fiveHourPct >= 80 ? 'warn' : undefined;
  const usageName = usageFull
    ? tr('rail.usageFull')
    : fiveHourPct !== null
      ? tr('rail.usageLimit', { pct: fiveHourPct })
      : tr('rail.usage');
  // The gear: what Estado counts as a warning, and a new version (applied here or published), both in its name.
  const warnings = warningCount();
  const release = releaseCardNow.value;
  const updateHint = updateAvailable.value
    ? tr(onlyUnapplied.value ? 'selfUpdate.railHintUnapplied' : 'selfUpdate.railHint')
    : release
      ? tr('rail.releaseHint', { version: release.version })
      : null;
  const accountName = [
    tr('shell.accountMenu'),
    warnings ? tr(warnings === 1 ? 'shell.warningsOne' : 'shell.warningsN', { n: warnings }) : null,
    updateHint,
  ]
    .filter(Boolean)
    .join(' · ');
  const currentTheme: Theme = s?.theme ?? 'system';

  const setTheme = async (next: Theme) => {
    if (next === currentTheme) return;
    const prev = appState.value;
    if (prev) appState.value = { ...prev, theme: next };
    try {
      await api.saveGeneral({ theme: next });
    } catch {
      if (appState.value) appState.value = { ...appState.value, theme: currentTheme };
      showToast(tr('files.failed', { detail: '' }));
    }
  };

  const setLanguage = async (next: Lang) => {
    if (next === lang) return;
    try {
      await api.saveGeneral({ language: next });
      const cur = appState.value;
      if (cur) appState.value = { ...cur, lang: next };
    } catch {
      showToast(tr('files.failed', { detail: '' }));
    }
  };

  /**
   * The mark is a link to the Bandeja, so a middle click or ⌘+click opens it in a tab like any other
   * address. Already there, the address would not change and nothing would happen: the list goes
   * back to its top and takes the focus instead.
   */
  const openInbox = (e: MouseEvent) => {
    if (route.value !== 'your-turn') return;
    e.preventDefault();
    const list = document.querySelector<HTMLElement>('.bt-col-inbox');
    if (!list) return;
    list.scrollTop = 0;
    list.focus({ preventScroll: true });
  };

  return (
    // Its tooltips open below; menus opened elsewhere never cover it (floating.ts).
    <header class="bt-topbar" data-tip-side="bottom" data-float-edge="">
      <div class="bt-topbar-left">
        <a
          class="bt-brand-btn"
          href={inboxHref()}
          aria-label={tr('shell.brandHome', { name: brandName })}
          aria-current={route.value === 'your-turn' ? 'page' : undefined}
          data-tip={tr('shell.brandHome', { name: brandName })}
          onClick={openInbox}
        >
          <span class="bt-brand-logo" aria-hidden="true">
            {cleanLogo ? <span dangerouslySetInnerHTML={{ __html: cleanLogo }} /> : <DefaultBrandMark />}
          </span>
          <span class="bt-brand-name">{brandName}</span>
        </a>

        {/* Only in a window of its own: in a browser tab they would repeat the browser's. */}
        {standalone.value ? (
          <div class="bt-history-nav">
            <Button
              variant="ghost"
              size="sm"
              icon="arrow-left"
              ariaLabel={tr('shell.historyBack')}
              tip={tr('shell.historyBack')}
              onClick={() => window.history.back()}
            />
            <Button
              variant="ghost"
              size="sm"
              icon="arrow-right"
              ariaLabel={tr('shell.historyForward')}
              tip={tr('shell.historyForward')}
              onClick={() => window.history.forward()}
            />
          </div>
        ) : null}
      </div>

      <div class="bt-topbar-center">
        {/* Named by the words it shows; the shortcut is only drawn. On Buscar the page's own field is
            the one: this gives way (⌘K still opens the palette, Palette.tsx). */}
        {route.value === 'search' ? null : (
          <button
            type="button"
            class="bt-search-trigger"
            aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'}
            onClick={onOpenPalette}
          >
            <DesignIcon name="search" size={14} />
            <span class="bt-search-trigger-text">{tr('shell.searchTrigger')}</span>
            <kbd class="bt-kbd" aria-hidden="true">{mac ? '⌘K' : 'Ctrl+K'}</kbd>
          </button>
        )}
      </div>

      <div class="bt-topbar-right">
        <div class="bt-topbar-alerts">
          <div class="bt-running-slot">
        {activeCount > 0 ? (
          <PopoverMenu
            open={openMenu === 'running'}
            onClose={closeMenu}
            align="right"
            role="dialog"
            label={tr('rail.running')}
            class="bt-popover-panel"
            trigger={
              <TopbarIndicator
                tone="surface"
                statusDot
                label={<><span class="bt-running-n">{activeCount}</span> <span class="bt-running-word">{tr('shell.runningShort')}</span></>}
                class="bt-topbar-running"
                active={openMenu === 'running'}
                ariaLabel={`${activeCount} ${tr('shell.runningShort')}`}
                tip={tr('rail.running')}
                ariaHaspopup="dialog"
                ariaExpanded={openMenu === 'running'}
                onClick={() => toggleMenu('running')}
              />
            }
          >
            <div class="bt-pop-head">
              <span class="bt-pop-title">{tr('rail.running')}</span>
              <a href="#/sessions" class="bt-pop-link" onClick={closeMenu}>
                {tr('yourTurn.seeAll')}
              </a>
            </div>
            <div class="bt-pop-list">
              {runningList.map((item) => {
                const isOrphan = item.state === 'orphan';
                const canStop =
                  !isOrphan && (item.state === 'running' || item.state === 'starting' || item.state === 'requires_action');
                const parent = item.parentId ? sessions.value.find((p) => p.id === item.parentId) : undefined;
                return (
                  <div key={item.id} class="bt-pop-item">
                    <div class="bt-pop-row">
                      <button
                        type="button"
                        class="bt-pop-item-btn"
                        onClick={() => openSessionTarget(item)}
                      >
                        {item.name}
                      </button>
                      {canStop ? (
                        <Button
                          variant="danger"
                          size="sm"
                          icon="stop"
                          title={tr('running.stopTurnHint')}
                          onClick={() => void interruptTurn(item.id)}
                        >
                          {tr('shell.stopTurn')}
                        </Button>
                      ) : null}
                    </div>
                    <span class="ds-meta">
                      {[
                        projectName(item.projectPath),
                        parent ? tr('session.childOfShort', { name: parent.name }) : null,
                        isOrphan ? tr('running.orphanMeta') : doingText(item),
                        item.busySince ? elapsed(lang, Math.max(0, now.value - item.busySince)) : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                    {item.tasks.map((task) => (
                      <div key={task.id} class="bt-pop-task">
                        <span class="ds-row-title">{task.description}</span>
                        <Button
                          variant="ghost"
                          size="sm"
                          icon="close"
                          ariaLabel={tr('running.stopTaskHint')}
                          title={tr('running.stopTaskHint')}
                          onClick={() => void stopSessionTask(item.id, task.id)}
                        />
                      </div>
                    ))}
                  </div>
                );
              })}

              {busyExternal.map((ext) => (
                <div key={ext.id} class="bt-pop-item">
                  <div class="bt-pop-row">
                    <button
                      type="button"
                      class="bt-pop-item-btn"
                      onClick={() => {
                        closeMenu();
                        openSession(ext.id, { outside: true });
                      }}
                    >
                      {ext.name ?? ext.id.slice(0, 8)}
                    </button>
                    <StatusBadge tone="green" dot>
                      {tr('running.outside')}
                    </StatusBadge>
                  </div>
                  <span class="ds-meta">{tr('outside.status.busy')}</span>
                </div>
              ))}
            </div>
          </PopoverMenu>
        ) : null}
          </div>

        <PopoverMenu
          open={openMenu === 'turn'}
          onClose={closeMenu}
          align="right"
          role="dialog"
          label={tr('rail.yourTurn')}
          class="bt-popover-panel"
          trigger={
            <TopbarIndicator
              icon="bell"
              count={c.yourTurn}
              active={openMenu === 'turn'}
              ariaLabel={c.yourTurn ? tr('rail.yourTurnN', { n: c.yourTurn }) : tr('rail.yourTurn')}
              tip={tr('rail.yourTurn')}
              ariaHaspopup="dialog"
              ariaExpanded={openMenu === 'turn'}
              onClick={() => toggleMenu('turn')}
            />
          }
        >
          <div class="bt-pop-head">
            <span class="bt-pop-title">{tr('rail.yourTurn')}</span>
            <a href={inboxHref()} class="bt-pop-link" onClick={closeMenu}>
              {tr('shell.openInbox')}
            </a>
          </div>
          <div class="bt-pop-list">
            {popCards.length === 0 && popRest === 0 ? (
              <p class="ds-meta bt-pop-empty">{tr('yourTurn.emptyTitle')}</p>
            ) : null}
            {popCards.map((card) => {
                const sub =
                  card.kind === 'ask'
                    ? askPhrase(card.ask, card.session.cwd)
                    : card.kind === 'cut'
                      ? tr('card.kind.cut')
                      : tr(stoppedKindKey(card.session, delegation.expired.has(card.session.id)));
                const targetDetail =
                  card.kind === 'ask' && card.ask.ask === 'permission'
                    ? askTargetDetail(card.ask, card.session.cwd)
                    : null;
                const isAnswering = card.kind === 'ask' && !!answeringIds[card.ask.id];
                return (
                  <div key={card.id} class="bt-pop-item">
                    <div class="bt-pop-row">
                      <button
                        type="button"
                        class="bt-pop-item-btn"
                        onClick={() => openSessionTarget(card.session, true)}
                      >
                        {card.session.name}
                      </button>
                      <span class="ds-meta ds-num">{ago(lang, card.at, now.value)}</span>
                    </div>
                    <span class="ds-meta">
                      {projectName(card.session.projectPath)} · {sub}
                    </span>
                    {targetDetail ? <code class="bt-pop-code ds-mono">{targetDetail}</code> : null}
                    {card.kind === 'ask' && card.ask.ask === 'permission' ? (
                      <div class="bt-pop-row">
                        <Button
                          variant="primary"
                          size="sm"
                          disabled={isAnswering}
                          onClick={() => { void answerPermission(card.session.id, card.ask.id); }}
                        >
                          {tr('ask.allowOnce')}
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => openSessionTarget(card.session, true)}
                        >
                          {tr('shell.openSession')}
                        </Button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            {popRest > 0 ? (
              <div class="bt-pop-item">
                <div class="bt-pop-row">
                  <span class="ds-ui">
                    {tr(
                      popCards.length
                        ? popRest === 1 ? 'shell.morePendingOne' : 'shell.morePendingN'
                        : popRest === 1 ? 'shell.otherPendingOne' : 'shell.otherPendingN',
                      { n: popRest },
                    )}
                  </span>
                </div>
                <a href={inboxHref()} class="bt-pop-link" onClick={closeMenu}>
                  {tr('shell.openInbox')}
                </a>
              </div>
            ) : null}
          </div>
        </PopoverMenu>
        </div>

        <PopoverMenu
          open={openMenu === 'usage'}
          onClose={closeMenu}
          align="right"
          role="dialog"
          label={tr('rail.usage')}
          class="bt-popover-panel"
          trigger={
            <TopbarIndicator
              icon="usage"
              value={fiveHourPct !== null ? `${fiveHourPct}%` : undefined}
              class="bt-topbar-usage"
              level={usageLevel}
              active={openMenu === 'usage'}
              ariaLabel={usageName}
              tip={tr('rail.usage')}
              ariaHaspopup="dialog"
              ariaExpanded={openMenu === 'usage'}
              onClick={() => toggleMenu('usage')}
            />
          }
        >
          <div class="bt-pop-head">
            <span class="bt-pop-title">{tr('rail.usage')}</span>
            <a href="#/usage" class="bt-pop-link" onClick={closeMenu}>
              {tr('context.detail')}
            </a>
          </div>
          <div class="bt-pop-list">
            {shownLimits.value.length === 0 ? (
              <p class="ds-meta bt-pop-empty">{tr('shell.noLimits')}</p>
            ) : (
              shownLimits.value.map((limit) => {
                const pct = limitPercent(limit.utilization);
                const typeKey = LIMIT_TYPE_KEY[limit.type] ?? 'usage.limitType.unknown';
                const statusKey = LIMIT_STATUS_KEY[limit.status];
                return (
                  <div key={limit.type} class="bt-pop-item">
                    <div class="bt-pop-row">
                      <span class="ds-ui">{tr(typeKey)}</span>
                      <StatusBadge tone={limit.status === 'rejected' ? 'red' : limit.status === 'allowed_warning' ? 'amber' : 'green'} class="ds-num">
                        {pct !== null ? `${pct}%` : tr(statusKey)}
                      </StatusBadge>
                    </div>
                    {limit.resetsAt !== null ? (
                      <span class="ds-meta">{tr('usage.renews', { when: dayTime(lang, limit.resetsAt) })}</span>
                    ) : null}
                  </div>
                );
              })
            )}
            {todayUsage ? (
              <div class="bt-pop-item">
                <div class="bt-pop-row">
                  <span class="ds-meta">{tr('shell.todayUsage')}</span>
                  <span class="ds-ui ds-num">{money(lang, todayUsage.totals.costUsd)}</span>
                </div>
              </div>
            ) : null}
          </div>
        </PopoverMenu>

        <TopbarIndicator
          icon="sparkles"
          class="bt-topbar-assistant"
          ariaLabel={tr('shell.assistant')}
          ariaKeyshortcuts={mac ? 'Meta+J' : 'Control+J'}
          tip={`${tr('shell.assistant')} (${mac ? '⌘J' : 'Ctrl+J'})`}
          onClick={onOpenGuide}
        />

        <PopoverMenu
          open={openMenu === 'account'}
          onClose={closeMenu}
          align="right"
          role="dialog"
          label={tr('shell.accountMenu')}
          class="bt-popover-panel"
          trigger={
            <TopbarIndicator
              icon="user"
              count={warnings}
              marker={!!updateHint}
              active={openMenu === 'account'}
              ariaLabel={accountName}
              tip={accountName}
              ariaHaspopup="dialog"
              ariaExpanded={openMenu === 'account'}
              onClick={() => toggleMenu('account')}
            />
          }
        >
          <div class="bt-pop-section">
            <span class="ds-meta">{tr('rail.themeMenu')}</span>
            <SegmentedControl
              size="sm"
              label={tr('rail.themeMenu')}
              value={currentTheme}
              onChange={(next) => { void setTheme(next); }}
              options={[
                { value: 'light', label: tr(THEME_LABEL_KEY.light), icon: 'sun' },
                { value: 'dark', label: tr(THEME_LABEL_KEY.dark), icon: 'moon' },
                { value: 'system', label: tr(THEME_LABEL_KEY.system), icon: 'monitor' },
              ]}
            />
          </div>

          <div class="bt-pop-section">
            <span class="ds-meta">{tr('status.language')}</span>
            <SegmentedControl
              size="sm"
              label={tr('status.language')}
              value={lang}
              onChange={(next) => { void setLanguage(next); }}
              options={[
                { value: 'es', label: 'Español' },
                { value: 'en', label: 'English' },
              ]}
            />
          </div>

          <div class="bt-pop-sep" role="separator" />

          {updateHint ? (
            <a href="#/settings/about" class="ds-btn ds-btn--ghost ds-btn--sm bt-menu-row bt-update-row" onClick={closeMenu}>
              <DesignIcon name="sparkles" size={14} />
              <span>{updateHint}</span>
              <StatusBadge tone="accent" class="ds-num">
                {tr(updateAvailable.value && onlyUnapplied.value ? 'selfUpdate.navChipUnapplied' : 'selfUpdate.navChip')}
              </StatusBadge>
            </a>
          ) : null}

          <a href="#/settings" class="ds-btn ds-btn--ghost ds-btn--sm bt-menu-row" onClick={closeMenu}>
            <DesignIcon name="settings" size={14} />
            <span>{tr('rail.settings')}</span>
          </a>
          <a href="#/status" class="ds-btn ds-btn--ghost ds-btn--sm bt-menu-row" onClick={closeMenu}>
            <DesignIcon name="activity" size={14} />
            <span>{tr('settings.status')}</span>
          </a>
          <a
            href={guideUrl()}
            target="_blank"
            rel="noopener noreferrer"
            class="ds-btn ds-btn--ghost ds-btn--sm bt-menu-row"
            onClick={closeMenu}
          >
            <DesignIcon name="help" size={14} />
            <span>{tr('rail.help')}</span>
          </a>

          {canClose() ? (
            <>
              <div class="bt-pop-sep" role="separator" />
              <Button
                variant="danger"
                size="sm"
                icon="power"
                class="bt-menu-row"
                onClick={() => {
                  closeMenu();
                  void askClose();
                }}
              >
                {tr('close.button')}
              </Button>
            </>
          ) : null}
        </PopoverMenu>
      </div>
    </header>
  );
}
