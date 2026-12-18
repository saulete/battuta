import { t } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { browserEnv, installWay, promptInstall } from '../install.ts';

/** Ajustes › Apariencia: how to have Battuta as an application in this browser (spec 4). */
export function InstallApp() {
  const tr = t.value;
  const way = installWay(browserEnv());
  return (
    <>
      <span class="lbl st-sub">{tr('install.label')}</span>
      {way === 'prompt' ? (
        <div class="st-line">
          <span class="meta st-grow">{tr('install.prompt')}</span>
          <Button type="button" onClick={() => void promptInstall()}>{tr('install.button')}</Button>
        </div>
      ) : <span class="meta">{tr(`install.${way}`)}</span>}
      {/* Not promised for Safari: its app keeps its own data and signing in there is unchecked. */}
      {way !== 'installed' && way !== 'firefox' && way !== 'safari' && <span class="meta">{tr('install.same')}</span>}
    </>
  );
}
