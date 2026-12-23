import { useState } from 'preact/hooks';
import { appState, t, go } from '../store.ts';
import { Button, Page, Sheet, StatusBadge, Switch } from '../design/primitives.tsx';
import { api } from '../api.ts';
import { showToast } from '../toast.ts';
import { askConfirm } from '../confirm.ts';
import { isOn } from '../modules.ts';
import { CATEGORIES, MODULES, PROFILES, listed, shownNeeds, switchable, toggleModule, type ModuleDef, type ModulesView, type ProfileId } from '../../../src/shared/modules.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { ModulesApps } from './ModulesApps.tsx';

const nameOf = (id: string) => t.value(`modules.name.${id}` as Key);
const names = (ids: string[]) => ids.map(nameOf).join(t.value('modules.and'));
const receive = (v: ModulesView) => { const s = appState.value; if (s) appState.value = { ...s, modules: v }; };

/**
 * Ajustes › Módulos: the whole catalogue by categories, drawn from the registry
 * (src/shared/modules.ts). Núcleo always on; a switch that carries
 * others, or closes the terminals, says so before (spec 8).
 */
export function ModulesSection() {
  const tr = t.value;
  const v = appState.value?.modules;
  const [busy, setBusy] = useState(false);
  // Núcleo folded: it has no switch, and the ones with a switch come into view (on the phone too).
  const [coreOpen, setCoreOpen] = useState(false);
  if (!v) return null;
  const set = async (m: ModuleDef, on: boolean) => {
    setBusy(true);
    try {
      const r = await api.setModule(m.id, on);
      receive(r.view);
      showToast(tr(on ? 'modules.turnedOn' : 'modules.turnedOff', { name: [m.id, ...r.carried].map(nameOf).join(tr('modules.and')) }));
    } catch { showToast(tr('modules.failed')); } finally { setBusy(false); }
  };
  // An app's switch: what else it carries comes back from the server, which knows its module.
  const setApp = async (id: string, on: boolean) => {
    const app = appState.value?.apps?.installed.find((a) => a.id === id);
    const name = (x: string) => (x === id && app ? app.names[appState.value?.lang === 'en' ? 'en' : 'es'] : nameOf(x));
    setBusy(true);
    try {
      const r = await api.setModule(id, on);
      receive(r.view);
      showToast(tr(on ? 'modules.turnedOn' : 'modules.turnedOff', { name: [id, ...r.carried].map(name).join(tr('modules.and')) }));
    } catch { showToast(tr('modules.failed')); } finally { setBusy(false); }
  };
  const flip = (m: ModuleDef) => {
    const on = !isOn(m.id);
    // What else changes, worked out with the same rule as the server, from what is on now.
    const now = { profile: v.start, overrides: Object.fromEntries(MODULES.filter(switchable).map((x) => [x.id, isOn(x.id)])) };
    const r = toggleModule(now, m.id, on);
    const carried = typeof r === 'string' ? [] : r.carried;
    const terminal = !on && (m.id === 'terminal');
    if (!carried.length && !terminal) { void set(m, on); return; }
    const body = [
      carried.length ? tr(on ? 'modules.confirmOnCarry' : 'modules.confirmOffCarry', { name: nameOf(m.id), names: names(carried) }) : '',
      terminal ? tr('modules.confirmTerminal') : '',
    ].filter(Boolean).join(' ');
    askConfirm({ title: tr(on ? 'modules.confirmOnTitle' : 'modules.confirmOffTitle', { name: nameOf(m.id) }), body, action: tr(on ? 'modules.onAction' : 'modules.offAction'), danger: !on, onYes: () => set(m, on) });
  };
  const restart = (p: ProfileId) => askConfirm({
    title: tr('modules.restartTitle', { profile: tr(`modules.profile.${p}`) }),
    body: tr('modules.restartBody', { profile: tr(`modules.profile.${p}`) }),
    action: tr('modules.restartAction', { profile: tr(`modules.profile.${p}`) }),
    onYes: async () => { try { receive(await api.chooseProfile(p)); } catch { showToast(tr('modules.failed')); } },
  });
  return (
    <section class="st-section modules">
      <span class="meta">{tr('modules.intro')}</span>
      <div class="st-line">
        <span class="st-label">{tr('modules.profileLabel')}</span>
        <StatusBadge tone={v.profile === 'custom' ? 'accent' : 'neutral'}>{tr(`modules.profile.${v.profile}`)}</StatusBadge>
        <span class="meta">{v.profile === 'custom' ? tr('modules.startedFrom', { profile: tr(`modules.profile.${v.start}`) }) : tr('modules.profileHint')}</span>
      </div>
      <div class="st-line">
        <span class="st-label">{tr('modules.restartFrom')}</span>
        {PROFILES.map((p) => <Button key={p} type="button" disabled={v.profile === p} onClick={() => restart(p)}>{tr(`modules.profile.${p}`)}</Button>)}
      </div>
      {CATEGORIES.map((c) => {
        const list = MODULES.filter((m) => m.category === c && listed(m));
        if (!list.length) return null;
        return (
          <div key={c} class="md-cat">
            <div class="md-cat-head">
              <h2 class="h2">{tr(`modules.cat.${c}`)}</h2>
              <span class="meta">{tr(`modules.catHint.${c}`)}</span>
              {c === 'core' && <Button variant="link" type="button" ariaExpanded={coreOpen} onClick={() => setCoreOpen(!coreOpen)}>{coreOpen ? tr('modules.coreHide') : tr('modules.coreShow', { n: list.length })}</Button>}
            </div>
            {(c !== 'core' || coreOpen) && <div class="panel st-list">
              {list.map((m) => {
                const on = isOn(m.id);
                const needs = shownNeeds(m);
                return (
                  <div key={m.id} class="st-row md-row">
                    <span class="st-grow md-text">
                      <span id={`md-${m.id}`} class="md-name">{nameOf(m.id)}</span>
                      <span class="meta">{tr(`modules.desc.${m.id}` as Key)}</span>
                      {needs.length > 0 && <span class="meta md-needs">{tr('modules.needs', { names: names(needs) })}</span>}
                    </span>
                    {m.category === 'core' ? <StatusBadge>{tr('modules.always')}</StatusBadge>
                      : <Switch checked={on} aria-labelledby={`md-${m.id}`} disabled={busy} onChange={() => flip(m)} />}
                  </div>
                );
              })}
            </div>}
          </div>
        );
      })}
      <ModulesApps busy={busy} flip={(id, on) => void setApp(id, on)} />
    </section>
  );
}

/**
 * The first start: a single question, whether developer tools are needed. «Sí» starts from the
 * `development` profile and «No» from `office`; nothing calls it a profile. An install from before
 * Módulos never sees it (it stays `development`).
 */
export function FirstStart() {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  const choose = async (p: ProfileId) => {
    setBusy(true);
    // Free models tried before this question were turned on with their warning: nothing to ask again.
    try { receive(await api.chooseProfile(p)); } catch { showToast(tr('modules.first.failed')); setBusy(false); }
  };
  const answers = [['yes', 'development'], ['no', 'office']] as const;
  return (
    <main class="bt-gate-page first-profile">
      <Page width="narrow" title={tr('modules.first.title')}>
        <Sheet>
          <div class="prepare-choices">
            {answers.map(([answer, p]) => (
              <button key={p} type="button" class="prepare-choice" aria-labelledby={`first-${answer}`} aria-describedby={`first-${answer}-hint`} disabled={busy} onClick={() => void choose(p)}>
                <span class="prepare-choice-text">
                  <strong id={`first-${answer}`}>{tr(`modules.first.${answer}`)}</strong>
                  <span class="meta" id={`first-${answer}-hint`}>{tr(`modules.first.${answer}Hint`)}</span>
                </span>
              </button>
            ))}
            <p class="meta">{tr('modules.first.hint')}</p>
          </div>
        </Sheet>
      </Page>
    </main>
  );
}

/** A screen of a module that is off (an old link, a bookmark): what it is and where it is turned on. `name`: an app's, from its page. */
export function ModuleOff({ id, name }: { id: string; name?: string }) {
  const tr = t.value;
  return (
    <Page class="module-off" width="narrow" title={tr('modules.off.title', { name: name ?? nameOf(id) })}>
      <Sheet>
        <p class="meta">{tr('modules.off.body')}</p>
        <p><Button variant="primary" type="button" onClick={() => go('settings', 'modules')}>{tr('modules.off.go')}</Button></p>
      </Sheet>
    </Page>
  );
}
