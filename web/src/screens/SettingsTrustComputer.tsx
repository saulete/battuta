import { useEffect, useState } from 'preact/hooks';
import { api } from '../api.ts';
import { t } from '../store.ts';
import { confirmed } from '../confirm.ts';
import { showToast } from '../toast.ts';
import { Switch } from '../design/primitives.tsx';

/**
 * Ajustes › Permisos: «Confiar en lo que hago en mi ordenador» (spec 6), this person's own. Turning it
 * on says first, in one line, what still asks, and is confirmed once; turning it off needs nothing.
 */
export function TrustComputerSwitch() {
  const tr = t.value;
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => { void api.trust().then((v) => setOn(v.on), () => setOn(null)); }, []);
  if (on === null) return null;
  const change = async (next: boolean) => {
    if (next && !(await confirmed({ title: tr('settings.trustComputerTitle'), body: tr('settings.trustComputerStill'), action: tr('settings.trustComputerConfirm') }))) return;
    try { setOn((await api.setTrust(next)).on); } catch { showToast(tr('settings.trustComputerFailed')); }
  };
  return (
    <>
      <div class="st-inline">
        <Switch checked={on} aria-labelledby="trust-computer" aria-describedby="trust-computer-hint" onChange={(next) => void change(next)} />
        <span id="trust-computer" class="label">{tr('settings.trustComputer')}</span>
      </div>
      <span id="trust-computer-hint" class="meta">{tr('settings.trustComputerHint')} {on && tr('settings.trustComputerStill')}</span>
    </>
  );
}
