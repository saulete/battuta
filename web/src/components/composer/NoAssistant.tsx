import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { appState, go, t } from '../../store.ts';
import { Button } from '../../design/primitives.tsx';
import { TryOpencode } from '../TryOpencode.tsx';

/** No assistant ready: what launching needs, the same wherever a session is launched. */
export function NoAssistant(): VNode {
  const tr = t.value;
  const st = appState.value;
  const [trying, setTrying] = useState(false);
  return (
    <div class="bt-launch-none">
      <p class="ds-ui" role="status">
        {tr('launch.noAssistant')}
      </p>
      <div class="bt-launch-none-actions">
        <Button variant="secondary" size="sm" onClick={() => go('settings', 'providers')}>
          {tr('launch.setupClaude')}
        </Button>
        {st?.opencode?.canTry && !trying ? (
          <Button variant="primary" size="sm" onClick={() => setTrying(true)}>
            {tr('tryOpencode.title')}
          </Button>
        ) : null}
      </div>
      {!st?.opencode?.canTry && st?.capabilities?.server ? <p class="ds-meta">{tr('tryOpencode.serverDecides')}</p> : null}
      {trying ? <TryOpencode /> : null}
    </div>
  );
}
