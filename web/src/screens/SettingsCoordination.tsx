import { useEffect, useState } from 'preact/hooks';
import type { TeamSettings } from '../../../src/shared/team.ts';
import { api } from '../api.ts';
import { t } from '../store.ts';
import { Button, Checkbox, Input, SegmentedControl } from '../design/primitives.tsx';
import { showToast } from '../toast.ts';
import { useGeneral } from './settings-general.ts';

/**
 * Ajustes › Sesiones coordinadoras (spec 6): the messages cap and the coordination's default and
 * brakes. «Ayudantes de ayudantes» is the depth in words: no is 2 (a coordinator and its helpers), yes is 3.
 */
export function Coordination() {
  const tr = t.value;
  const [g, save] = useGeneral();
  const [v, setV] = useState<string | null>(null);
  const [team, setTeam] = useState<TeamSettings | null>(null);
  const [form, setForm] = useState<{ children: string; open: string; depth: string } | null>(null);
  useEffect(() => { void api.teamSettings().then((x) => { setTeam(x); setForm({ children: String(x.childrenPerSession), open: String(x.openChildren), depth: String(x.depth) }); }, () => {}); }, []);
  if (!g || !team || !form) return null;
  const now = g.coordinatorCap ?? 30;
  const value = v ?? String(now);
  const n = Number(value);
  const ok = Number.isInteger(n) && n >= 1 && n <= 100;
  const children = Number(form.children);
  const open = Number(form.open);
  const depth = Number(form.depth);
  const valid = Number.isInteger(children) && children >= 1 && children <= 20 && Number.isInteger(open) && open >= 1 && open <= 20 && Number.isInteger(depth) && depth >= 2 && depth <= 3;
  const changed = children !== team.childrenPerSession || open !== team.openChildren || depth !== team.depth;
  const saveTeam = async () => {
    try { const x = await api.saveTeamSettings({ childrenPerSession: children, openChildren: open, depth }); setTeam(x); showToast(tr('status.saved')); }
    catch { showToast(tr('team.switchFailed')); }
  };
  const toggleDefault = async (on: boolean) => {
    try { const x = await api.saveTeamSettings({ defaultOn: on }); setTeam(x); }
    catch { showToast(tr('team.switchFailed')); }
  };
  return (
    <>
      <section class="st-section">
        <span class="lbl">{tr('settings.capLabel')}</span>
        <div class="st-line">
          <Input class="st-num ds-num" type="number" min={1} max={100} value={value} aria-label={tr('settings.capLabel')} onInput={(e) => setV((e.target as HTMLInputElement).value)} />
          <Button size="sm" type="button" disabled={!ok || n === now} onClick={() => void save({ coordinatorCap: n })}>{tr('status.save')}</Button>
        </div>
        <span class="meta ds-meta">{tr('settings.capHint')}</span>
      </section>
      <section class="st-section">
        <label class="st-line">
          <Checkbox checked={team.defaultOn} onChange={(e) => void toggleDefault((e.target as HTMLInputElement).checked)} />
          <span class="st-label">{tr('team.settings.defaultOn')}</span>
        </label>
        <span class="meta ds-meta">{tr('team.settings.defaultOnHint')}</span>
      </section>
      <section class="st-section">
        <span class="lbl">{tr('team.settings.children')}</span>
        <div class="st-line">
          <Input class="st-num ds-num" type="number" min={1} max={20} value={form.children} aria-label={tr('team.settings.children')} onInput={(e) => setForm({ ...form, children: (e.target as HTMLInputElement).value })} />
          <span class="meta ds-meta">{tr('team.settings.childrenHint')}</span>
        </div>
      </section>
      <section class="st-section">
        <span class="lbl">{tr('team.settings.open')}</span>
        <div class="st-line">
          <Input class="st-num ds-num" type="number" min={1} max={20} value={form.open} aria-label={tr('team.settings.open')} onInput={(e) => setForm({ ...form, open: (e.target as HTMLInputElement).value })} />
          <span class="meta ds-meta">{tr('team.settings.openHint')}</span>
        </div>
      </section>
      <section class="st-section">
        <span class="lbl">{tr('team.settings.depth')}</span>
        <div class="st-line">
          <SegmentedControl label={tr('team.settings.depth')} value={form.depth} onChange={(next) => setForm({ ...form, depth: next })} options={[
            { value: '3', label: tr('team.settings.depthYes') },
            { value: '2', label: tr('team.settings.depthNo') },
          ]} />
          <span class="meta ds-meta">{tr('team.settings.depthHint')}</span>
        </div>
      </section>
      <section class="st-section">
        <div class="st-line">
          <Button size="sm" type="button" disabled={!valid || !changed} onClick={() => void saveTeam()}>{tr('status.save')}</Button>
        </div>
      </section>
    </>
  );
}
