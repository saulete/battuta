import { signal } from '@preact/signals';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { api } from '../api.ts';
import { appState, t } from '../store.ts';
import { Button, Dialog } from '../design/primitives.tsx';
import { followOpencode } from '../models.ts';
import { TryProgress } from './try-progress.tsx';
import type { OpencodeSettingsView } from '../../../src/shared/api.ts';

/** Where each free model's policy is: OpenCode's own page. */
export const FREE_MODELS_POLICY = 'https://opencode.ai/docs/zen/';

/** «Probar sin cuenta ni clave» is offered until OpenCode and its free models are both on. */
export const tryOffered = (): boolean => {
  const x = appState.value?.opencode;
  return !!x?.canTry && !(x.on && x.freeModels);
};
/** How often the download is asked about while it runs (the server keeps it if the page goes). */
const POLL_MS = 1000;

/** «Probar sin cuenta ni clave» opened from Estado or a chat's notice: the dialog in the shell shows it. */
export const tryOpencodeOpen = signal(false);

/** The page follows at once what the server answered (the server tells the other tabs). */
function follow(v: OpencodeSettingsView): void {
  const s = appState.value;
  if (!s) return;
  followOpencode(s.opencode?.on, v.opencode.on);
  appState.value = { ...s, opencode: { ...s.opencode, ...v.opencode, freeModels: v.freeModels.on } };
}

/**
 * The sentence on what is sent and to whom, whole (where the data goes, that some keep it or train
 * on it, outside the EU, what not to use it with, other people's data) with each model's policy. It is the only warning:
 * the button that turns the free models on names it as its description, and asks nothing more.
 */
export function TryWarning({ id }: { id: string }) {
  const tr = t.value;
  return (
    <p id={id} class="meta try-note">
      {tr('tryOpencode.data')} {tr('tryOpencode.change')} {tr('tryOpencode.others')}{' '}
      <a href={FREE_MODELS_POLICY} target="_blank" rel="noopener noreferrer">{tr('tryOpencode.policy')}</a>
    </p>
  );
}

/**
 * Trying OpenCode with its free models, for whoever draws its button: its state from the server,
 * followed each second while its program downloads, «go» (one request however many presses) and
 * «stop». `onDone` runs once both are on with the program checked, after a «go» from here.
 */
export function useTryOpencode(onDone?: () => void) {
  const [v, setV] = useState<OpencodeSettingsView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  /** Asked here: only then does «ready» end it (OpenCode on before, its free models off, is not this). */
  const [asked, setAsked] = useState(false);
  const askedNow = useRef(false);
  /** Held at once: two presses before the page draws the button off still send one request. */
  const going = useRef(false);
  const result = useRef<HTMLParagraphElement>(null);
  const progress = useRef<HTMLSpanElement>(null);
  // Each answer, once asked here, goes to the whole page at once (the server tells the other tabs too).
  const load = () => api.opencodeSettings().then((n) => { setV(n); if (askedNow.current) follow(n); return n; }, () => null);
  useEffect(() => { void load(); }, []);
  const downloading = v?.program?.state === 'downloading';
  useEffect(() => {
    if (!downloading) return;
    const timer = setInterval(() => { void load(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [downloading]);
  /** Both on with the program checked, whoever asked (a reload during the download did not ask here). */
  const tried = !!v && v.opencode.on && v.freeModels.on && v.program?.state === 'ready';
  const done = asked && tried;
  const failed = asked && v?.program?.state === 'failed';
  useEffect(() => {
    if (!v || !asked) return;
    if (done || failed) {
      // The focus to what happened, so a screen reader hears it.
      requestAnimationFrame(() => result.current?.focus());
      if (done) onDone?.();
    }
  }, [done, failed]);
  const go = async () => {
    if (going.current) return;
    going.current = true;
    setBusy(true);
    setError(false);
    setAsked(true);
    askedNow.current = true;
    try {
      const n = await api.tryOpencode();
      setV(n);
      follow(n);
      if (n.program?.state === 'downloading') {
        // The button that had the focus is gone: the progress has it.
        requestAnimationFrame(() => progress.current?.focus());
      }
    } catch { setError(true); } finally { going.current = false; setBusy(false); }
  };
  const stop = async () => {
    setBusy(true);
    try { const n = await api.setOpencode(false); setV(n); follow(n); setAsked(false); askedNow.current = false; } catch { setError(true); } finally { setBusy(false); }
  };
  const ready = v?.program?.state === 'ready';
  return { v, busy, error, asked, done, tried, failed, downloading, ready, go, stop, result, progress };
}

/** Megabytes, in the page's language. */
export const megabytes = (bytes: number): string => new Intl.NumberFormat(appState.value?.lang ?? 'es', { style: 'unit', unit: 'megabyte', maximumFractionDigits: 0 }).format(bytes / 1e6);

/** Why the download failed, in words. */
export const downloadWhy = (v: OpencodeSettingsView | null): string => t.value('settings.opencodeFailed', { why: t.value(`engine.opencodeDownload.${v?.program?.reason ?? 'other'}` as never) });

/**
 * «Probar sin cuenta ni clave»: OpenCode and its free models on in one step, the warning right above
 * its button. While its program downloads, the progress is in view and it can be stopped; a failure
 * says why and offers trying again. On a server it is this person's only. Used in «Nueva sesión»,
 * Estado and Ajustes; the first time draws its own button with the same pieces.
 */
export function TryOpencode({ onDone }: { onDone?: () => void }) {
  const tr = t.value;
  const s = appState.value;
  const x = useTryOpencode(onDone);
  const { v, busy, done, failed, ready } = x;
  const noteId = useId();
  if (!s) return null;
  const goLabel = failed ? tr('settings.opencodeRetry') : tr(ready ? 'tryOpencode.goReady' : 'tryOpencode.go');
  return (
    <div class="try-opencode">
      <TryWarning id={noteId} />
      {v?.sizes && !ready && <p class="meta">{tr('tryOpencode.size', { download: megabytes(v.sizes.download), disk: megabytes(v.sizes.disk) })}</p>}
      {s.capabilities?.server && <p class="meta">{tr('tryOpencode.forYou')}</p>}
      {done ? (
        <p ref={x.result} tabIndex={-1} class="meta prepare-test ok" role="status">{tr('tryOpencode.done')}</p>
      ) : x.downloading && v?.program ? (
        <TryProgress program={v.program} statusRef={x.progress} busy={busy} onCancel={x.asked ? () => void x.stop() : undefined} />
      ) : (
        <>
          {failed && <p ref={x.result} tabIndex={-1} class="meta prepare-test bad try-failed" role="alert">{downloadWhy(v)}</p>}
          {x.error && <p class="meta prepare-test bad" role="alert">{tr('startup.guide.error')}</p>}
          <div class="prepare-row">
            <Button variant="primary" type="button" ariaDescribedby={noteId} disabled={busy || !v} onClick={() => void x.go()}>
              {goLabel}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

/** The same, as a dialog: from Estado and from a chat's notice. Esc or «Cerrar» closes it; a download goes on. */
export function TryOpencodeDialog() {
  const open = tryOpencodeOpen.value;
  const tr = t.value;
  if (!open) return null;
  const close = () => { tryOpencodeOpen.value = false; };
  return (
    <Dialog
      class="try-dialog"
      title={tr('tryOpencode.title')}
      initialFocus="title"
      onClose={close}
      actions={<Button type="button" onClick={close}>{tr('tryOpencode.close')}</Button>}
    >
      <p class="meta">{tr('tryOpencode.hint')}</p>
      <TryOpencode />
    </Dialog>
  );
}
