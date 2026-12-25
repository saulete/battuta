import { useEffect, useState } from 'preact/hooks';
import { assistantName } from '../assistants.ts';
import { t, appState } from '../store.ts';
import { isOn } from '../modules.ts';
import { api, type RuleView } from '../api.ts';
import { projectName } from '../sessions.ts';
import { showToast } from '../toast.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { Button, EmptyNotice, SegmentedControl, Switch } from '../design/primitives.tsx';
import { SHIFT_TAB } from '../components/ModelPicker.tsx';
import { dayTime } from '../routines.ts';
import { defaults, modesFor, MODE_ICON } from '../models.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { namedOf, useConnectorRuleNames } from './rule-connector-names.ts';
import { failed } from './settings-provider-card.tsx';
import { rulePlain } from './SettingsModels.tsx';
import { TrustComputerSwitch } from './SettingsTrustComputer.tsx';

export const permissionsIntroKey = (): 'settings.permissionsIntroOffice' | 'settings.permissionsIntro' =>
  isOn('worktrees') ? 'settings.permissionsIntro' : 'settings.permissionsIntroOffice';

const save = async (x: Parameters<typeof api.setDefaults>[0]) => { try { defaults.value = await api.setDefaults(x); } catch { failed(); } };

/** Ajustes › Permisos (spec 6): the starting mode and «Permitir siempre» in plain words. */
export function PermissionsSection() {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const d = defaults.value;
  const [rules, setRules] = useState<RuleView[] | null>(null);
  const [project, setProject] = useState('');
  // A connector's rule names the tool by its technical id, which the person never sees: its name on
  // screen and a short line of what the tool does come from the connectors' own view.
  const named = useConnectorRuleNames(rules);
  const load = () => api.rules().then(setRules, () => setRules([]));
  useEffect(() => { void load(); }, []);
  const remove = async (r: RuleView) => {
    try { await api.removeRule(r.id); } catch { failed(); return; }
    await load();
    showToast(tr('settings.removed'), async () => { await api.restoreRule(r.id); await load(); });
  };
  const paths = [...new Set((rules ?? []).map((r) => r.projectPath))];
  const shown = (rules ?? []).filter((r) => !project || r.projectPath === project).sort((a, b) => b.createdAt - a.createdAt);
  return (
    <section class="st-section">
      <span class="label st-sub">{tr('settings.permissionsDefault')}</span>
      <div class="st-choice" role="radiogroup" aria-label={tr('settings.permissionsDefault')}>
        {modesFor(true, d.allowBypass, d.permissionMode).map((m) => (
          <button key={m} type="button" role="radio" aria-checked={m === d.permissionMode} class={`menu-item mode-item${m === d.permissionMode ? ' on' : ''}${m === 'bypassPermissions' ? ' danger' : ''}`} onClick={() => void save({ permissionMode: m })}>
            <DesignIcon name={MODE_ICON[m] ?? 'hand'} size={18} class="mode-icon" />
            <span class="mode-text"><span class="mode-name">{tr(`modes.${m}` as Key)}</span><span class="mode-help">{tr(`modeHelp.${m}` as Key)}</span></span>
            {m === d.permissionMode && <DesignIcon name="check" size={14} class="tick" />}
          </button>
        ))}
      </div>
      <span class="label st-sub">{tr('settings.alwaysTitle')}</span>
      <span class="meta">{tr(permissionsIntroKey())}</span>
      {rules && rules.length > 0 && paths.length > 1 && (
        <SegmentedControl
          label={tr('settings.filter')}
          value={project}
          onChange={setProject}
          options={[
            { value: '', label: tr('settings.projectAll') },
            ...paths.map((p) => ({ value: p, label: p ? projectName(p) : tr('settings.allProjects') })),
          ]}
        />
      )}
      {rules && (shown.length === 0 ? <EmptyNotice>{tr('settings.noRules')}</EmptyNotice> : (
        <div class="panel st-list">
          {shown.map((r) => (
            <div key={r.id} class="st-row">
              <span class="st-rule grow" title={r.rule}>{rulePlain(r.rule, (r as RuleView & { match?: 'args' }).match, namedOf(r.rule, named))}{r.kind === 'mailbox' && r.actor ? ` · ${tr('rulePlain.forActor', { actor: tr(`rulePlain.actor.${r.actor.kind}` as Key, { id: r.actorName ?? r.actor.id.slice(0, 8) }) })}` : ''}</span>
              <span class="meta">{r.assistant ? `${assistantName(r)} · ` : ''}{r.projectPath ? projectName(r.projectPath) : tr('settings.allProjects')}{r.by ? ` · ${tr('settings.ruleBy', { name: r.by.name })}` : ''} · {dayTime(lang, r.createdAt).split(' ')[0]}</span>
              <Button variant="ghost" class="danger-ghost" type="button" onClick={() => void remove(r)}>{tr('settings.remove')}</Button>
            </div>
          ))}
        </div>
      ))}
      <span class="meta">{tr('settings.claudeRulesToo')}</span>
    </section>
  );
}

/**
 * Ajustes › Avanzado › Permisos con menos preguntas: «Permitir saltarse los permisos» and «Confiar en lo
 * que hago en mi ordenador», each with everything it warns of.
 */
export function PermissionsMoreSection() {
  const tr = t.value;
  const d = defaults.value;
  return (
    <section class="st-section">
      <div class="st-inline">
        <Switch checked={d.allowBypass} aria-labelledby="allow-bypass" onChange={(next) => void save({ allowBypass: next })} />
        <span id="allow-bypass" class="label">{tr('settings.allowBypass')}</span>
      </div>
      <span class="meta">{tr('settings.allowBypassHint', { key: SHIFT_TAB })}</span>
      <TrustComputerSwitch />
    </section>
  );
}
