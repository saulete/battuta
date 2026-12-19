import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { appState, t } from '../store.ts';
import { Button, StatusBadge, Switch } from '../design/primitives.tsx';
import { isOn } from '../modules.ts';
import { api } from '../api.ts';
import { askConfirm } from '../confirm.ts';
import { showToast } from '../toast.ts';
import type { AppsView } from '../../../src/shared/api.ts';
import { AppInstallBlock, AppsPendingRestart, installProblemText, receiveApps } from './ModulesAppInstall.tsx';

type Copy = NonNullable<AppsView['installs']>['copies'][number];

/**
 * Ajustes › Módulos, «Aplicaciones» (docs/spec.md, «Aplicaciones»): each app of this installation
 * with its switch, one that did not load (Estado says why), and each app this data folder had that
 * is not installed now. Without an extension, apps are installed here as copies of a folder: each
 * copy can be updated from that folder or uninstalled, and what changed waits for a restart. An app
 * named in `BATTUTA_APP_PATHS` says so and is changed there.
 */
export function ModulesApps({ busy, flip }: { busy: boolean; flip: (id: string, on: boolean) => void }): VNode | null {
  const tr = t.value;
  const s = appState.value;
  const v = s?.apps;
  const [acting, setActing] = useState(false);
  const ins = v?.installs;
  if (!v || (!v.installed.length && !v.missing.length && !ins?.installable)) return null;
  const lang = s.lang === 'en' ? 'en' : 'es';
  const copies = new Map((ins?.copies ?? []).map((c) => [c.id, c]));
  const pending = new Set(ins?.pending ?? []);
  const nameOf = (id: string, c?: Copy) => v.installed.find((a) => a.id === id)?.names[lang] ?? c?.names?.[lang] ?? id;
  const act = async (run: () => Promise<{ apps: AppsView }>, done: string) => {
    setActing(true);
    try { receiveApps((await run()).apps); showToast(done); } catch (e) { showToast(installProblemText(e, tr)); } finally { setActing(false); }
  };
  const update = (c: Copy) => void act(() => api.updateApp(c.id), tr('modules.updated', { name: nameOf(c.id, c) }));
  const uninstall = (c: Copy) => askConfirm({
    title: tr('modules.uninstallTitle', { name: nameOf(c.id, c) }),
    body: tr('modules.uninstallBody', { folder: c.source }),
    action: tr('modules.appUninstall'),
    danger: true,
    onYes: () => act(() => api.uninstallApp(c.id), tr('modules.uninstalled', { name: nameOf(c.id, c) })),
  });
  /** What a copy says and offers: where it came from, and its two buttons (only where the page installs). */
  const copyLines = (c: Copy | undefined) => (c && ins?.installable ? (
    <>
      <span class="meta">{tr('modules.appCopied', { folder: c.source, when: new Date(c.copiedAt).toLocaleString() })}</span>
      <span class="st-line">
        <Button variant="link" size="sm" type="button" disabled={acting} onClick={() => update(c)}>{tr('modules.appUpdate')}</Button>
        <Button variant="link" size="sm" type="button" disabled={acting} onClick={() => uninstall(c)}>{tr('modules.appUninstall')}</Button>
      </span>
    </>
  ) : null);
  // Copies that are not running in this start: installed since, or their copy did not load.
  const notLoaded = [...copies.values()].filter((c) => !v.installed.some((a) => a.id === c.id));
  return (
    <div class="md-cat">
      <div class="md-cat-head">
        <h2 class="h2">{tr('modules.appsTitle')}</h2>
        <span class="meta">{tr(ins?.installable ? 'modules.appsHintInstall' : 'modules.appsHint')}</span>
      </div>
      {pending.size > 0 && <AppsPendingRestart restart={ins?.restart} />}
      {(v.installed.length > 0 || notLoaded.length > 0 || v.missing.length > 0) && <div class="panel st-list">
        {v.installed.map((a) => {
          const c = copies.get(a.id);
          const leaving = pending.has(a.id) && !c;
          return (
            <div key={a.id} class="st-row md-row">
              <span class="st-grow md-text">
                <span id={`md-${a.id}`} class="md-name">{a.names[lang]}</span>
                <span class="meta">{a.descriptions?.[lang]}</span>
                {a.state === 'failed' ? <span class="meta md-needs">{tr('modules.appFailed')}</span> : null}
                {leaving ? <span class="meta md-needs">{tr('modules.appPendingOut')}</span>
                  : c ? (pending.has(a.id) ? <span class="meta md-needs">{tr('modules.appPendingIn')}</span> : null)
                  : ins?.installable ? <span class="meta">{tr('modules.appNamed')}</span> : null}
                {copyLines(c)}
              </span>
              {leaving ? <StatusBadge tone="amber">{tr('modules.appPendingBadge')}</StatusBadge>
                : a.state === 'failed' ? <StatusBadge tone="amber">{tr('modules.appFailedBadge')}</StatusBadge>
                : <Switch checked={isOn(a.id)} aria-labelledby={`md-${a.id}`} disabled={busy} onChange={() => flip(a.id, !isOn(a.id))} />}
            </div>
          );
        })}
        {notLoaded.map((c) => (
          <div key={`copy-${c.id}`} class="st-row md-row">
            <span class="st-grow md-text">
              <span class="md-name">{nameOf(c.id, c)}</span>
              <span class="meta md-needs">{tr(pending.has(c.id) ? 'modules.appPendingIn' : 'modules.appNotLoaded')}</span>
              {copyLines(c)}
            </span>
            <StatusBadge tone="amber">{tr(pending.has(c.id) ? 'modules.appPendingBadge' : 'modules.appFailedBadge')}</StatusBadge>
          </div>
        ))}
        {v.missing.filter((id) => !copies.has(id)).map((id) => (
          <div key={id} class="st-row md-row">
            <span class="st-grow md-text">
              <span class="md-name">{id}</span>
              <span class="meta">{tr('modules.appMissing')}</span>
            </span>
            <StatusBadge tone="amber">{tr('modules.appMissingBadge')}</StatusBadge>
          </div>
        ))}
      </div>}
      {ins?.installable && <AppInstallBlock />}
    </div>
  );
}
