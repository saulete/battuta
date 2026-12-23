import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { askClose, canClose } from '../close.ts';
import { paletteOpen } from '../components/Palette.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { AiIcon, Button, PopoverMenu } from '../design/primitives.tsx';
import { inboxSheetOpen, returnToInboxList } from '../inbox/index.ts';
import { loadMailUnread, mailUnread, openMail } from '../mail.ts';
import { openNewSession } from '../new-session.ts';
import { originSection, sessionHome } from '../session-origin.ts';
import { counts } from '../sessions.ts';
import { go, route, sessionOrigin, t } from '../store.ts';
import { AUTOMATE, DESTINATIONS, automateRoute, destinationOn } from './destinations.ts';
import { appName, shownApps } from '../app-kit/shown.ts';
import './shell.css';

/** Fixed mobile bottom navigation (< 900px): Inbox, Sessions, + (new session or the Asistente), Deliverables, More. */
export function MobileBar({ onOpenGuide }: { onOpenGuide: () => void }): VNode {
  const tr = t.value;
  const [moreOpen, setMoreOpen] = useState(false);
  const [plusOpen, setPlusOpen] = useState(false);
  const c = counts.value;

  const showMail = destinationOn(DESTINATIONS.mail);
  const showDeliverables = destinationOn(DESTINATIONS.deliverables);
  const showAutomate = destinationOn(AUTOMATE);
  const mailCount = mailUnread.value;
  const origin = sessionOrigin.value;
  const onSession = route.value === 'session' || route.value === 'outside';
  // Where the session on screen belongs (issues 189, 317). The section it came from lights here too;
  // the Bandeja as its origin lights Sesiones; Automatizar and Proyectos have no item of their own
  // (they live in «Más»), so an origin there lights «Más».
  const home = onSession ? sessionHome(origin) : null;
  const section = home === 'origin' && origin ? originSection(origin) : null;
  const isInboxActive = route.value === 'your-turn';
  const isSessionsActive = route.value === 'sessions' || route.value === 'new' || home === 'sessions';
  const isMailActive = route.value === 'mail';
  const isDeliverablesActive = route.value === 'deliverables' || section === 'deliverables';
  const isProjectsActive = route.value === 'projects' || route.value === 'project' || (!!section && typeof section === 'object');
  const isAutomateActive = route.value === 'recipes' || route.value === 'routines' || route.value === 'flows' || route.value === 'library' || section === 'automate';
  const isTasksActive = route.value === DESTINATIONS.tasks.route;
  const apps = shownApps();
  const isAppActive = apps.some((a) => route.value === a.id);
  const isUsageActive = route.value === 'usage';
  const isSettingsActive = route.value === 'settings' || route.value === 'design';
  const isStatusActive = route.value === 'status';
  const isSearchActive = route.value === 'search';
  const deliverablesInMore = showMail && showDeliverables;
  const isMoreActive = isProjectsActive || isAutomateActive || isTasksActive || isAppActive || isUsageActive || isSettingsActive || isStatusActive || isSearchActive || (deliverablesInMore && isDeliverablesActive);
  useEffect(() => { if (showMail) void loadMailUnread(); }, [showMail]);

  const closeMore = () => setMoreOpen(false);
  const closePlus = () => setPlusOpen(false);

  return (
    <nav class="bt-mobile-bar" aria-label={tr('rail.nav')}>
      <button
        type="button"
        class={`bt-mobile-item${isInboxActive ? ' is-active' : ''}`}
        aria-current={isInboxActive ? 'page' : undefined}
        onClick={() => {
          // A sheet takes the list's place and the address does not change: close it, with no new step.
          // Without a sheet it is ordinary navigation, which also drops guide and project.
          if (route.value === DESTINATIONS.inbox.route && inboxSheetOpen.value) returnToInboxList();
          else go(DESTINATIONS.inbox.route);
        }}
      >
        <DesignIcon name={DESTINATIONS.inbox.icon} size={20} />
        <span>{tr('shell.inbox')}</span>
      </button>

      {/* Sesiones in the place of Proyectos (issue 189): its column groups them by project already. */}
      <button
        type="button"
        class={`bt-mobile-item${isSessionsActive ? ' is-active' : ''}`}
        aria-current={isSessionsActive ? 'page' : undefined}
        aria-label={c.running > 0 ? tr('sessions.navN', { n: c.running }) : undefined}
        onClick={() => go(DESTINATIONS.sessions.route)}
      >
        <DesignIcon name={DESTINATIONS.sessions.icon} size={20} />
        <span>{tr('sessions.title')}</span>
      </button>

      {/* «+»: a new session, or the Asistente (the phone's header has no room for it). */}
      <PopoverMenu
        open={plusOpen}
        onClose={closePlus}
        side="top"
        role="menu"
        label={tr('shell.createMenu')}
        class="bt-plus-menu"
        trigger={
          <button
            type="button"
            class="bt-mobile-item bt-mobile-item--primary"
            aria-label={tr('shell.createMenu')}
            aria-haspopup="menu"
            aria-expanded={plusOpen}
            onClick={() => setPlusOpen((v) => !v)}
          >
            <AiIcon icon="plus" size={20} />
          </button>
        }
      >
        <button
          type="button"
          role="menuitem"
          class="ds-menu-item ds-menu-item--ai"
          onClick={() => {
            closePlus();
            openNewSession();
          }}
        >
          <AiIcon icon="plus" size={14} />
          <span>{tr('rail.newSession')}</span>
        </button>
        <button
          type="button"
          role="menuitem"
          class="ds-menu-item ds-menu-item--ai"
          onClick={() => {
            closePlus();
            onOpenGuide();
          }}
        >
          <AiIcon size={14} />
          <span>{tr('shell.assistant')}</span>
        </button>
      </PopoverMenu>

      {showMail ? (
        <button
          type="button"
          class={`bt-mobile-item${isMailActive ? ' is-active' : ''}`}
          aria-current={isMailActive ? 'page' : undefined}
          aria-label={mailCount ? tr('mail.navUnread', { n: mailCount }) : undefined}
          onClick={() => openMail()}
        >
          <DesignIcon name={DESTINATIONS.mail.icon} size={20} />
          <span>{tr('mail.tab')}</span>
          {mailCount > 0 ? <span class="bt-mobile-count ds-tnum" aria-hidden="true">{mailCount}</span> : null}
        </button>
      ) : showDeliverables ? (
        <button
          type="button"
          class={`bt-mobile-item${isDeliverablesActive ? ' is-active' : ''}`}
          aria-current={isDeliverablesActive ? 'page' : undefined}
          onClick={() => go(DESTINATIONS.deliverables.route)}
        >
          <DesignIcon name={DESTINATIONS.deliverables.icon} size={20} />
          <span>{tr('rail.deliverables')}</span>
        </button>
      ) : null}

      <PopoverMenu
        open={moreOpen}
        onClose={closeMore}
        align="right"
        side="top"
        role="dialog"
        label={tr('shell.moreMenu')}
        class="bt-popover-panel"
        trigger={
          <button
            type="button"
            class={`bt-mobile-item${isMoreActive ? ' is-active' : ''}`}
            aria-current={isMoreActive && !moreOpen ? 'page' : undefined}
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((v) => !v)}
          >
            <DesignIcon name="more" size={20} />
            <span>{tr('shell.moreMenu')}</span>
          </button>
        }
      >
        {/* Tareas lives here on a phone: the bar keeps its five places. */}
        {destinationOn(DESTINATIONS.tasks) ? (
          <Button
            variant="ghost"
            size="sm"
            icon={DESTINATIONS.tasks.icon}
            class="bt-menu-row"
            active={isTasksActive}
            ariaCurrent={isTasksActive ? 'page' : undefined}
            onClick={() => {
              closeMore();
              go(DESTINATIONS.tasks.route);
            }}
          >
            {tr('rail.tasks')}
          </Button>
        ) : null}
        {deliverablesInMore ? (
          <Button
            variant="ghost"
            size="sm"
            icon={DESTINATIONS.deliverables.icon}
            class="bt-menu-row"
            active={isDeliverablesActive}
            ariaCurrent={isDeliverablesActive ? 'page' : undefined}
            onClick={() => {
              closeMore();
              go(DESTINATIONS.deliverables.route);
            }}
          >
            {tr('rail.deliverables')}
          </Button>
        ) : null}
        {apps.map((a) => (
          <Button
            key={a.id}
            variant="ghost"
            size="sm"
            icon={a.icon}
            class="bt-menu-row"
            active={route.value === a.id}
            ariaCurrent={route.value === a.id ? 'page' : undefined}
            onClick={() => {
              closeMore();
              go(a.id);
            }}
          >
            {appName(a)}
          </Button>
        ))}
        <Button
          variant="ghost"
          size="sm"
          icon={DESTINATIONS.search.icon}
          class="bt-menu-row"
          active={isSearchActive}
          ariaCurrent={isSearchActive ? 'page' : undefined}
          onClick={() => {
            closeMore();
            paletteOpen.value = true;
          }}
        >
          {tr('rail.search')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          icon={DESTINATIONS.projects.icon}
          class="bt-menu-row"
          active={isProjectsActive}
          ariaCurrent={isProjectsActive ? 'page' : undefined}
          onClick={() => {
            closeMore();
            go(DESTINATIONS.projects.route);
          }}
        >
          {tr('rail.projects')}
        </Button>
        {showAutomate ? (
          <Button
            variant="ghost"
            size="sm"
            icon={AUTOMATE.icon}
            class="bt-menu-row"
            active={isAutomateActive}
            ariaCurrent={isAutomateActive ? 'page' : undefined}
            onClick={() => {
              closeMore();
              go(automateRoute());
            }}
          >
            {tr('rail.automate')}
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="sm"
          icon={DESTINATIONS.usage.icon}
          class="bt-menu-row"
          active={isUsageActive}
          ariaCurrent={isUsageActive ? 'page' : undefined}
          onClick={() => {
            closeMore();
            go(DESTINATIONS.usage.route);
          }}
        >
          {tr('rail.usage')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          icon={DESTINATIONS.settings.icon}
          class="bt-menu-row"
          active={isSettingsActive}
          ariaCurrent={isSettingsActive ? 'page' : undefined}
          onClick={() => {
            closeMore();
            go(DESTINATIONS.settings.route);
          }}
        >
          {tr('rail.settings')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          icon={DESTINATIONS.status.icon}
          class="bt-menu-row"
          active={isStatusActive}
          ariaCurrent={isStatusActive ? 'page' : undefined}
          onClick={() => {
            closeMore();
            go(DESTINATIONS.status.route);
          }}
        >
          {tr('settings.status')}
        </Button>
        {canClose() ? (
          <Button
            variant="danger"
            size="sm"
            icon="power"
            class="bt-menu-row"
            onClick={() => {
              closeMore();
              void askClose();
            }}
          >
            {tr('close.button')}
          </Button>
        ) : null}
      </PopoverMenu>
    </nav>
  );
}
