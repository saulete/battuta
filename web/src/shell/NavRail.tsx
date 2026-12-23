import { useEffect } from 'preact/hooks';
import type { VNode } from 'preact';
import { DesignIcon } from '../design/Icon.tsx';
import { LAYOUT } from '../design/layout.ts';
import { Button, ProjectAvatar } from '../design/primitives.tsx';
import { loadMailUnread, mailUnread, openMail } from '../mail.ts';
import { openNewSession } from '../new-session.ts';
import { originSection, sessionHome } from '../session-origin.ts';
import { counts, projectCounts, projects, railProjects } from '../sessions.ts';
import { go, route, routeId, sessionOrigin, t } from '../store.ts';
import { AUTOMATE, DESTINATIONS, automateRoute, destinationOn } from './destinations.ts';
import { RailApps } from './RailApps.tsx';
import './shell.css';

/** Pure left navigation rail (56px folded / 216px expanded): Bandeja, Sesiones, Tareas, Entregables, Automatizar, the «Aplicaciones» (Paneles and the apps), Proyectos, and 1 flat row per project. */
export function NavRail({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }): VNode {
  const tr = t.value;
  const c = counts.value;
  const width = collapsed ? LAYOUT.railFolded : LAYOUT.railExpanded;
  const showMail = destinationOn(DESTINATIONS.mail);
  const showDeliverables = destinationOn(DESTINATIONS.deliverables);
  const showTasks = destinationOn(DESTINATIONS.tasks);
  const showAutomate = destinationOn(AUTOMATE);
  const mailCount = mailUnread.value;
  const visibleProjectsCount = projects.value.filter((p) => !p.hidden && !p.app).length;
  // The rail stays airy: Mi Espacio plus the last five projects; «Proyectos» has the rest.
  const allRailProjects = railProjects.value;
  const shownRailProjects = [
    ...allRailProjects.filter((p) => p.space).slice(0, 1),
    ...allRailProjects.filter((p) => !p.space).slice(0, 5),
  ];

  const origin = sessionOrigin.value;
  const onSession = route.value === 'session' || route.value === 'outside';
  // Where the session on screen belongs (issues 189, 317): the section it came from, or Sesiones.
  // The Bandeja is an origin too, and Sesiones is what lights with it.
  const home = onSession ? sessionHome(origin) : null;
  const section = home === 'origin' && origin ? originSection(origin) : null;
  const projectSection = section && typeof section === 'object' ? section.project : null;
  const activeProjectId = route.value === 'project' ? routeId.value : projectSection;
  const activeProjectShown = !!activeProjectId && shownRailProjects.some((p) => p.id === activeProjectId);
  const isInboxActive = route.value === 'your-turn';
  const isSessionsActive = route.value === 'sessions' || route.value === 'new' || home === 'sessions';
  const isMailActive = route.value === 'mail';
  const isProjectsActive = route.value === 'projects' || (!!activeProjectId && !activeProjectShown);
  const inboxName = c.yourTurn > 0 ? tr('rail.yourTurnN', { n: c.yourTurn }) : tr('shell.inbox');
  const sessionsName = c.running > 0 ? tr('sessions.navN', { n: c.running }) : tr('sessions.title');
  const isAutomateActive = route.value === 'recipes' || route.value === 'routines' || route.value === 'flows' || route.value === 'library' || section === 'automate';
  const isDeliverablesActive = route.value === 'deliverables' || section === 'deliverables';
  const isTasksActive = route.value === 'tasks';
  useEffect(() => { if (showMail) void loadMailUnread(); }, [showMail]);

  return (
    <aside
      class={`bt-rail${collapsed ? ' is-collapsed' : ''}`}
      style={{ width: `${width}px` }}
      data-collapsed={collapsed ? 'true' : 'false'}
      data-tip-side={collapsed ? 'right' : undefined}
      aria-label={tr('rail.nav')}
    >
      <Button
        variant="primary"
        size="md"
        icon="plus"
        ai
        class="bt-rail-new"
        ariaLabel={tr('rail.newSession')}
        tip={collapsed ? tr('rail.newSession') : undefined}
        onClick={openNewSession}
      >
        {!collapsed ? <span>{tr('rail.newSession')}</span> : null}
      </Button>

      <nav class="bt-rail-nav" aria-label={tr('rail.sections')}>
        <button
          type="button"
          class={`bt-rail-item${isInboxActive ? ' is-active' : ''}`}
          aria-current={isInboxActive ? 'page' : undefined}
          aria-label={inboxName}
          data-tip={collapsed ? inboxName : undefined}
          onClick={() => go(DESTINATIONS.inbox.route)}
        >
          <span class="bt-rail-icon">
            <DesignIcon name={DESTINATIONS.inbox.icon} size={20} />
            {(collapsed && c.yourTurn > 0) || (!c.yourTurn && c.toSee > 0) ? (
              <span class={`bt-rail-icon-dot${c.yourTurn > 0 ? ' bt-rail-icon-dot--amber' : ' bt-rail-icon-dot--accent'}`} aria-hidden="true" />
            ) : null}
          </span>
          {!collapsed ? <span class="bt-rail-item-label">{tr('shell.inbox')}</span> : null}
          {!collapsed && c.yourTurn > 0 ? <span class="bt-rail-count bt-rail-count--amber ds-tnum" aria-hidden="true">{c.yourTurn}</span> : null}
        </button>

        {/* Sesiones (issue 189): always there, with the number of those that work. */}
        <button
          type="button"
          class={`bt-rail-item${isSessionsActive ? ' is-active' : ''}`}
          aria-current={isSessionsActive ? 'page' : undefined}
          aria-label={sessionsName}
          data-tip={collapsed ? sessionsName : undefined}
          onClick={() => go(DESTINATIONS.sessions.route)}
        >
          <span class="bt-rail-icon">
            <DesignIcon name={DESTINATIONS.sessions.icon} size={20} />
            {collapsed && c.running > 0 ? <span class="bt-rail-icon-dot bt-rail-icon-dot--accent" aria-hidden="true" /> : null}
          </span>
          {!collapsed ? <span class="bt-rail-item-label">{tr('sessions.title')}</span> : null}
          {!collapsed && c.running > 0 ? <span class="bt-rail-count ds-tnum" aria-hidden="true">{c.running}</span> : null}
        </button>

        {showMail ? (
          <button
            type="button"
            class={`bt-rail-item${isMailActive ? ' is-active' : ''}`}
            aria-current={isMailActive ? 'page' : undefined}
            aria-label={mailCount ? tr('mail.navUnread', { n: mailCount }) : tr('mail.tab')}
            data-tip={collapsed ? (mailCount ? tr('mail.navUnread', { n: mailCount }) : tr('mail.tab')) : undefined}
            onClick={() => openMail()}
          >
            <span class="bt-rail-icon"><DesignIcon name={DESTINATIONS.mail.icon} size={20} /></span>
            {!collapsed ? <span class="bt-rail-item-label">{tr('mail.tab')}</span> : null}
            {!collapsed && mailCount > 0 ? <span class="bt-rail-count ds-tnum" aria-hidden="true">{mailCount}</span> : null}
          </button>
        ) : null}

        {showTasks ? (
          <button
            type="button"
            class={`bt-rail-item${isTasksActive ? ' is-active' : ''}`}
            aria-current={isTasksActive ? 'page' : undefined}
            aria-label={tr('rail.tasks')}
            data-tip={collapsed ? tr('rail.tasks') : undefined}
            onClick={() => go(DESTINATIONS.tasks.route)}
          >
            <span class="bt-rail-icon"><DesignIcon name={DESTINATIONS.tasks.icon} size={20} /></span>
            {!collapsed ? <span class="bt-rail-item-label">{tr('rail.tasks')}</span> : null}
          </button>
        ) : null}

        {showDeliverables ? (
          <button
            type="button"
            class={`bt-rail-item${isDeliverablesActive ? ' is-active' : ''}`}
            aria-current={isDeliverablesActive ? 'page' : undefined}
            aria-label={tr('rail.deliverables')}
            data-tip={collapsed ? tr('rail.deliverables') : undefined}
            onClick={() => go(DESTINATIONS.deliverables.route)}
          >
            <span class="bt-rail-icon"><DesignIcon name={DESTINATIONS.deliverables.icon} size={20} /></span>
            {!collapsed ? <span class="bt-rail-item-label">{tr('rail.deliverables')}</span> : null}
          </button>
        ) : null}

        {showAutomate ? (
          <button
            type="button"
            class={`bt-rail-item${isAutomateActive ? ' is-active' : ''}`}
            aria-current={isAutomateActive ? 'page' : undefined}
            aria-label={tr('rail.automate')}
            data-tip={collapsed ? tr('rail.automate') : undefined}
            onClick={() => go(automateRoute())}
          >
            <span class="bt-rail-icon"><DesignIcon name={AUTOMATE.icon} size={20} /></span>
            {!collapsed ? <span class="bt-rail-item-label">{tr('rail.automate')}</span> : null}
          </button>
        ) : null}
      </nav>

      {/* Aplicaciones: Paneles and the apps, under one heading (spec 6). */}
      <RailApps collapsed={collapsed} />

      <div class="bt-rail-sep" role="separator" />

      <div class="bt-rail-projects-door">
        <button
          type="button"
          class={`bt-rail-item${isProjectsActive ? ' is-active' : ''}`}
          aria-current={isProjectsActive ? 'page' : undefined}
          aria-label={tr('rail.allProjects', { n: visibleProjectsCount })}
          data-tip={collapsed ? tr('rail.allProjects', { n: visibleProjectsCount }) : undefined}
          onClick={() => go(DESTINATIONS.projects.route)}
        >
          <span class="bt-rail-icon"><DesignIcon name={DESTINATIONS.projects.icon} size={20} /></span>
          {!collapsed ? <span class="bt-rail-item-label">{tr('rail.allProjectsPlain')}</span> : null}
        </button>
      </div>

      <section class="bt-rail-projects" aria-label={tr('rail.projects')}>
        {shownRailProjects.map((p) => {
          const pc = projectCounts(p.path);
          const active = activeProjectId === p.id;
          const dot = pc.yourTurn > 0 ? 'amber' : pc.active > 0 ? 'accent' : null;
          const tip = `${p.name}${p.starred ? ` · ${tr('rail.pinned')}` : ''}`;
          return (
            <button
              key={p.id}
              type="button"
              class={`bt-rail-item${active ? ' is-active' : ''}`}
              aria-current={active ? 'page' : undefined}
              aria-label={tip}
              data-tip={collapsed ? tip : undefined}
              onClick={() => go('project', p.id)}
            >
              <ProjectAvatar name={p.name} space={!!p.space} icon={p.space ? 'home' : undefined} dot={dot} size="md" />
              {!collapsed ? <span class="bt-rail-item-label">{p.name}</span> : null}
              {!collapsed && p.starred ? <DesignIcon name="star" size={12} class="bt-rail-star" label={tr('rail.pinned')} /> : null}
            </button>
          );
        })}

      </section>

      <div class="bt-rail-foot">
        <Button
          variant="ghost"
          size="sm"
          icon={collapsed ? 'sidebar-expand' : 'sidebar-collapse'}
          ariaLabel={tr(collapsed ? 'rail.expand' : 'rail.collapse')}
          tip={tr(collapsed ? 'rail.expand' : 'rail.collapse')}
          ariaExpanded={!collapsed}
          onClick={onToggle}
        />
      </div>
    </aside>
  );
}
