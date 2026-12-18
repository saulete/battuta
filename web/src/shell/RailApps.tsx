import type { VNode } from 'preact';
import { DesignIcon } from '../design/Icon.tsx';
import { go, route, t } from '../store.ts';
import { appName, shownApps } from '../app-kit/shown.ts';
import { AppPart, appCall } from '../app-kit/guard.tsx';
import type { AppPage } from '../app-kit/list.ts';

/**
 * «Aplicaciones» in the rail (spec 6): every app the page shows (Paneles among them), under one
 * heading. On an app's screen its own places unfold beneath it (`AppRail.subs`). Folded, each app is
 * its icon, with a dot when something of it waits for the person.
 */
export function RailApps({ collapsed }: { collapsed: boolean }): VNode | null {
  const tr = t.value;
  const apps = shownApps();
  if (!apps.length) return null;

  return (
    <section class="bt-rail-apps" aria-label={tr('rail.apps')}>
      {!collapsed ? <h2 class="bt-rail-group" aria-hidden="true">{tr('rail.apps')}</h2> : null}
      {apps.map((app) => <RailApp key={app.id} app={app} collapsed={collapsed} />)}
    </section>
  );
}

function RailApp({ app, collapsed }: { app: AppPage; collapsed: boolean }): VNode {
  const on = route.value === app.id;
  const waiting = appCall(app.id, 'rail', () => app.rail?.count?.() ?? 0, 0);
  const name = appName(app);
  const label = appCall(app.id, 'rail', () => app.rail?.label?.() ?? name, name);
  const Subs = app.rail?.subs;
  return (
    <>
      <button
        type="button"
        class={`bt-rail-item${on && !collapsed && Subs ? ' is-open' : on ? ' is-active' : ''}`}
        aria-current={on && (collapsed || !Subs) ? 'page' : undefined}
        aria-expanded={collapsed || !Subs ? undefined : on}
        aria-label={label}
        data-tip={collapsed ? label : undefined}
        onClick={() => go(app.id)}
      >
        <span class="bt-rail-icon">
          <DesignIcon name={app.icon} size={20} />
          {collapsed && waiting > 0 ? <span class="bt-rail-icon-dot bt-rail-icon-dot--amber" aria-hidden="true" /> : null}
        </span>
        {!collapsed ? <span class="bt-rail-item-label">{name}</span> : null}
        {!collapsed && !on && waiting > 0 ? <span class="bt-rail-count ds-tnum" aria-hidden="true">{waiting}</span> : null}
        {!collapsed && Subs ? <DesignIcon name={on ? 'chevron-up' : 'chevron-down'} size={14} class="bt-rail-chevron" /> : null}
      </button>
      {on && !collapsed && Subs ? <AppPart app={app.id} what="rail"><Subs /></AppPart> : null}
    </>
  );
}
