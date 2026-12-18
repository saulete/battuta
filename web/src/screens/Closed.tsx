import { useEffect, useRef } from 'preact/hooks';
import { appState, t } from '../store.ts';
import { Button, Page, Sheet } from '../design/primitives.tsx';
import { isBack, reopensAtLogin } from '../close.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { showToast } from '../toast.ts';

/** The command that starts a copy from the code: a command, not a text to translate. */
const START = 'npm start';
/** How often a visible closed page looks whether Battuta answers again. */
const LOOK_MS = 4000;

/**
 * «Battuta está cerrada»: what happened and how to open it again (the icon, or `npm start`
 * in a copy from the code; with the autostart, at login). Not the red «sin conexión»: it is
 * expected. While the tab is visible it looks every few seconds, and reloads only once what answers
 * proves it is this Battuta. Everything it says is already in the page: there is no server now.
 */
export function Closed({ lookMs = LOOK_MS, reload = () => location.reload() }: { lookMs?: number; reload?: () => void }) {
  const tr = t.value;
  const install = appState.value?.capabilities?.install;
  const page = useRef<HTMLElement>(null);
  useEffect(() => {
    // The heading takes the focus (read once); the live region is the line under it, without buttons.
    const title = page.current?.querySelector<HTMLElement>('.ds-page-title');
    if (title) {
      title.tabIndex = -1;
      title.focus();
    }
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const look = async () => {
      timer = null;
      if (stop) return;
      if (document.visibilityState === 'visible' && (await isBack())) { reload(); return; }
      if (!stop) timer = setTimeout(() => void look(), lookMs);
    };
    timer = setTimeout(() => void look(), lookMs);
    const onVisible = () => { if (document.visibilityState === 'visible' && timer) { clearTimeout(timer); void look(); } };
    document.addEventListener('visibilitychange', onVisible);
    return () => { stop = true; if (timer) clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, []);
  return (
    <main ref={page} class="bt-gate-page closed-page">
      <Page width="narrow" title={tr('close.closedTitle')}>
        <Sheet>
          <div class="closed-box">
            <p role="status" aria-live="polite">{tr('close.closedBody')}</p>
            {install === 'app' ? <p>{tr('close.openApp')}</p> : (
              <>
                <p>{tr('close.openSource')}</p>
                <div class="banner-line resume-command">
                  <code class="mono">{START}</code>
                  <Button size="sm" type="button" onClick={() => void navigator.clipboard.writeText(START).then(() => showToast(tr('close.copied')), () => {})}><DesignIcon name="copy" size={12} />{tr('session.copy')}</Button>
                </div>
              </>
            )}
            {reopensAtLogin.value && <p>{tr('close.openLogin')}</p>}
            <p class="meta">{tr('close.reloads')}</p>
          </div>
        </Sheet>
      </Page>
    </main>
  );
}
