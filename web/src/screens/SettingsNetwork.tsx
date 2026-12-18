import { ApiError } from '../api.ts';
import { t } from '../store.ts';
import { showToast } from '../toast.ts';
import { Switch } from '../design/primitives.tsx';
import { useGeneral } from './settings-general.ts';

/**
 * Ajustes › General › Red: whether connectors, and flows, may reach a private network (spec 6). Both
 * are the server's own and off by default; only whoever administers this Battuta changes them (the
 * one person, or whom the layer of several people says, contract 7). For anyone else they show as
 * they are, off to the touch, with who decides. On or off, this computer and a cloud's metadata are never reached.
 */
export function NetworkSection() {
  const tr = t.value;
  const [g, save] = useGeneral();
  if (!g) return null;
  const admin = g.administers === true;
  const notAdmin = (e: unknown) => {
    if (!(e instanceof ApiError && e.status === 403)) return false;
    showToast(tr('settingsNetwork.notAdmin'));
    return true;
  };
  const row = (key: 'allowPrivateNetworks' | 'flowsPrivateNetworks', label: 'settingsNetwork.connectors' | 'settingsNetwork.flows', hint: 'settingsNetwork.connectorsHint' | 'settingsNetwork.flowsHint') => (
    <div class="st-row md-row" data-setting={key}>
      <span class="st-grow md-text">
        <span id={`net-${key}`} class="md-name">{tr(label)}</span>
        <span id={`net-${key}-hint`} class="meta">{tr(hint)}</span>
      </span>
      <Switch checked={g[key] === true} aria-labelledby={`net-${key}`} aria-describedby={`net-${key}-hint`} {...(admin ? {} : { offReason: tr('settingsNetwork.adminOnly') })} onChange={() => void save({ [key]: g[key] !== true }, notAdmin)} />
    </div>
  );
  return (
    <section class="st-section">
      <span class="meta ds-meta">{tr('settingsNetwork.lead')}</span>
      {!admin && <span class="meta ds-meta" data-admin-only>{tr('settingsNetwork.adminOnly')}</span>}
      <div class="panel st-list">
        {row('allowPrivateNetworks', 'settingsNetwork.connectors', 'settingsNetwork.connectorsHint')}
        {row('flowsPrivateNetworks', 'settingsNetwork.flows', 'settingsNetwork.flowsHint')}
      </div>
    </section>
  );
}
