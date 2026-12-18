import { useEffect } from 'preact/hooks';
import { t, appState } from '../store.ts';
import { api, ApiError } from '../api.ts';
import { cloudError, cloudView, shownCloud } from '../usage.ts';
import { ago } from '../format.ts';
import { runStartupAction, startupActions, startupLine } from '../startup.ts';
import { BannerBar, Button } from '../design/primitives.tsx';
import { userActed } from '../user-acted.ts';

/** Claude Code's routines in the cloud, in Rutinas: when the list is read again and the line that says how it is. */

const lang = () => appState.value?.lang ?? 'es';

/** The cloud list is read again when it is older than this (spec 6). */
const CLOUD_STALE_MS = 3_600_000;
/**
 * «Actualizar», by hand or by the clock. A failure is this page's, for the line: it is not kept
 * with the list, so a visit after it does not bring the line back.
 */
export function refreshCloud(): void {
  void api.refreshCloud().then(
    () => { cloudError.value = null; },
    (e: unknown) => {
      const body = e instanceof ApiError ? e.body as { error?: string; detail?: string } | null : null;
      cloudError.value = body?.detail || body?.error || 'cloud-failed';
    },
  );
}

/**
 * «No se pudieron actualizar las de la nube · actualizado hace X · Reintentar» (spec 6); an old
 * or never read list says so with «Actualizar», since a page opened from its address does not
 * refresh it by itself (spec 4).
 */
export function CloudState() {
  const tr = t.value;
  const v = shownCloud.value;
  if (v.busy) return null;
  if (cloudError.value) {
    // A blocked start-up is the reason a cloud routine cannot run: say it, not a bare refresh error.
    const st = appState.value?.startup;
    const retry = <Button size="sm" onClick={refreshCloud}>{tr('cloud.retry')}</Button>;
    // One short line with the way to fix it, not the whole start-up card: on a phone the list stays in view.
    if (st?.block) {
      const line = startupLine(st, st.code, st.vars);
      const ways = startupActions(st, st.code, 'chat');
      const fix = ways.find((a) => a.label === 'startup.act.providers') ?? ways[0];
      return (
        <BannerBar tone="amber" action={retry}>
          {tr(line.key, line.vars)}
          {fix && <>{' '}<Button variant="link" type="button" onClick={() => void runStartupAction(fix)}>{tr(fix.label)}</Button></>}
        </BannerBar>
      );
    }
    const last = v.at ? ago(lang(), v.at) : tr('cloud.agoNever');
    return <BannerBar tone="amber" action={retry}>{tr('cloud.failed', { when: last })}</BannerBar>;
  }
  const update = <Button variant="link" class="rt-cloud-update" type="button" onClick={refreshCloud}>{tr('cloud.update')}</Button>;
  if (!v.at) return <p class="meta rt-cloud-line">{tr('cloud.never')} · {update}</p>;
  if (Date.now() - v.at > CLOUD_STALE_MS) return <p class="meta rt-cloud-line">{tr('cloud.stale', { when: ago(lang(), v.at) })} · {update}</p>;
  if (v.incomplete) return <p class="meta">{tr('cloud.incomplete')}</p>;
  return null;
}

/**
 * The cloud ones: on opening if the data is an hour old, then every hour while Rutinas is open.
 * After a failure only «Reintentar» tries again: no silent loop of service sessions. Never
 * because of the address alone (spec 4): a page that boots into Rutinas, or whose
 * address another site changed, waits for the user to act in it; until then «Actualizar».
 */
export function useCloudRefresh(): void {
  useEffect(() => {
    // Claude Code turned off, or unable to work now (not set up, another assistant the one ready): no
    // service session of it, so no refresh by itself; «Actualizar» at the foot still asks by hand.
    const stale = () => !!appState.value?.ready?.includes('claude-code') && userActed.value && !cloudError.value && (!shownCloud.value.at || Date.now() - shownCloud.value.at > CLOUD_STALE_MS);
    // Opened first thing, the page may not have read the cached list yet: read it before deciding (a
    // refresh starts a service session, which spends).
    void (shownCloud.value.at ? Promise.resolve() : api.cloud().then((c) => { cloudView.value = c; }, () => {}))
      .then(() => { if (stale() && !shownCloud.value.busy) refreshCloud(); });
    const c = setInterval(() => { if (stale()) refreshCloud(); }, 300_000);
    return () => clearInterval(c);
  }, []);
}
