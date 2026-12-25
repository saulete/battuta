import { useState } from 'preact/hooks';
import { LanguagePicker } from '../components/LanguagePicker.tsx';
import { InstallApp } from '../components/InstallApp.tsx';
import { resolveActiveSkin, saveUiPrefs } from '../ui-prefs.ts';
import { t, appState, go } from '../store.ts';
import { api } from '../api.ts';
import { showToast } from '../toast.ts';
import { confirmed } from '../confirm.ts';
import { Button, Input, SegmentedControl, Switch } from '../design/primitives.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { DEV_TOOLS, devToolsOn, setDevTools } from '../dev-tools.ts';
import { officeKey, technicalOn } from '../modules.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import type { SkinId } from '../../../src/shared/api.ts';
import { failed, useGeneral } from './settings-general.ts';

/** The blocks of Ajustes › General, and what «Avanzado» keeps of the look. */

/** After a change of language: said in the language just chosen, never in the one left. */
export const sayLangRestart = (): void => { showToast(t.value('status.langRestart')); };

const SKIN_OPTIONS: readonly { id: SkinId; label: Key }[] = [
  { id: 'warm', label: 'design.skins.warm' },
  { id: 'corp', label: 'design.skins.corp' },
  { id: 'terra', label: 'design.skins.terra' },
];

/** Ajustes › General: the theme, the skin (when it is not fixed), the language, and Battuta as an application (spec 4). */
export function Appearance() {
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
      {g && (
        <>
          <LanguagePicker id="settings-language" class="st-line" labelClass="st-label" selectClass="st-select" onSaved={sayLangRestart} />
          <InstallApp />
        </>
      )}
    </section>
  );
}

/** Ajustes › General: Battuta's notices on this device. The block's title names the choice. */
export function Notifications() {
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

/**
 * Ajustes › General: developer tools, yes or no. It is not a setting of its own: it shows whether any
 * of the modules of development is on, and turns them on or off (the terminal, version control and
 * worktrees), leaving every other module as it was. One by one, and the rest of modules, in Módulos.
 */
export function DevTools() {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  if (!appState.value?.modules) return null;
  const names = (ids: string[]) => new Intl.ListFormat(appState.value?.lang ?? 'es', { type: 'conjunction' }).format(ids.map((id) => tr(`modules.name.${id}` as Key)));
  const change = async (on: boolean) => {
    if (!on) {
      const off = devToolsOn();
      const body = [tr('settings.devToolsOffBody', { names: names(off) }), off.includes('terminal') ? tr('modules.confirmTerminal') : ''].filter(Boolean).join(' ');
      if (!(await confirmed({ title: tr('settings.devToolsOffTitle'), body, action: tr('modules.offAction'), danger: true }))) return;
    }
    setBusy(true);
    const left = await setDevTools(on);
    setBusy(false);
    showToast(left.length ? tr(on ? 'modules.gitOffer.failed' : 'settings.devToolsOffFailed', { names: names(left) }) : tr(on ? 'modules.gitOffer.done' : 'settings.devToolsOffDone'));
  };
  // On with some of them off, turned off one by one in Módulos: which ones are missing.
  const missing = technicalOn() ? DEV_TOOLS.filter((id) => !devToolsOn().includes(id)) : [];
  return (
    <section class="st-section">
      <div class="st-inline">
        <Switch checked={technicalOn()} aria-labelledby="dev-tools" aria-describedby={missing.length ? 'dev-tools-missing dev-tools-hint' : 'dev-tools-hint'} disabled={busy} onChange={(next) => void change(next)} />
        <span id="dev-tools" class="label">{tr('settings.devToolsSwitch')}</span>
      </div>
      {missing.length > 0 && <span id="dev-tools-missing" role="status">{tr(missing.length === 1 ? 'settings.devToolsMissing' : 'settings.devToolsMissingMany', { names: names([...missing]) })}</span>}
      <span id="dev-tools-hint" class="meta">{tr('settings.devToolsHint')}</span>
      <Button variant="link" class="st-link" type="button" onClick={() => go('settings', 'modules')}>{tr('settings.modulesAndApps')}</Button>
    </section>
  );
}

/**
 * Ajustes › Avanzado › Más sobre el aspecto: «Recientes» in the rail (the sessions that did something in
 * the last N hours, 1 to 168; this person's) and the design scheme.
 */
export function AppearanceMore() {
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
      <a href="#/design" class="st-design-link">
        <DesignIcon name="palette" size={15} />
        <span>{tr('design.menu')}</span>
      </a>
    </section>
  );
}
