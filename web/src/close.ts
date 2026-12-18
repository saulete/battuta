import { effect, signal } from '@preact/signals';
import { appState, t } from './store.ts';
import { battutaClosed } from './closed-flag.ts';
import { api, ApiError, sessionHeader } from './api.ts';
import { askConfirm } from './confirm.ts';
import { showToast } from './toast.ts';
import { restartViewOpen } from './components/RestartPrepDialog.tsx';
import { lossLine } from './restart-loss.ts';

/**
 * «Cerrar Battuta»: the same prepared stop as a restart, without the start at the end.
 * Only offered where the server says it may close from (this machine, never on a server).
 */

export { battutaClosed };
/** Whether it opens again by itself at login, read while the close is prepared. */
export const reopensAtLogin = signal(false);

let looked = false;
effect(() => {
  const p = appState.value?.restartPrep;
  // Every tab, while it still can: whether the closed page says it opens again at login.
  if (p?.kind === 'close' && !looked) { looked = true; void api.general().then((g) => { reopensAtLogin.value = g.autostart === true; }, () => {}); }
  if (p?.kind !== 'close') looked = false;
  // The close goes ahead (its last event, before the server stops): every tab, not only the one that asked.
  if (p?.kind === 'close' && p.phase === 'restarting') battutaClosed.value = true;
});
// Closed: nothing more goes out with the session (api.ts refuses; another program may answer on this port).

/** Whether this page may offer the button: the server's own rule, never guessed here. */
export const canClose = () => appState.value?.capabilities?.close === true;

/** The button's action: asks first, then prepares the close; with something working its wait opens. */
export async function askClose(): Promise<void> {
  const tr = t.value;
  // The autostart line only when it is installed: otherwise Battuta reopening on Monday looks like a fault.
  // What waits for an answer is lost too; with nothing working the close goes at once.
  const [autostart, loss] = await Promise.all([api.general().then((g) => g.autostart === true, () => false), lossLine()]);
  reopensAtLogin.value = autostart;
  const body = [tr('close.confirmBody'), tr('close.confirmRoutines'), ...(reopensAtLogin.value ? [tr('close.confirmAutostart')] : []), ...(loss ? [loss] : [])].join(' ');
  askConfirm({
    title: tr('close.confirmTitle'), body, action: tr('close.button'), danger: true,
    onYes: async () => {
      try {
        await api.prepareRestart('close');
        // Nothing working closes at once (the closed page comes with the event); otherwise its wait.
        if (!battutaClosed.value) restartViewOpen.value = true;
      } catch (e) {
        showToast(e instanceof ApiError && e.status === 409 ? tr('close.busy') : tr('close.failed'));
      }
    },
  });
}

const b64url = (buf: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/**
 * Whether `proof` is the one only this Battuta can make for this page (server/auth.ts, pageProof):
 * keyed by the session's signature, which the page never sends.
 */
export async function proofMatches(sessionSig: string, nonce: string, proof: string | undefined): Promise<boolean> {
  if (!proof) return false;
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return false;
  const enc = new TextEncoder();
  const key = await subtle.importKey('raw', enc.encode(sessionSig), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await subtle.sign('HMAC', key, enc.encode(`whoami-page:${nonce}`))) === proof;
}

/**
 * Once: does this Battuta answer again on this address? Only the session's id and time go out; a
 * server that is not this Battuta cannot answer with the right proof.
 */
export async function isBack(): Promise<boolean> {
  const [sid, issued, sig] = sessionHeader().split('.');
  if (!sid || !issued || !sig) return false;
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(18));
  const nonce = b64url(bytes.buffer);
  try {
    const res = await fetch(`/api/whoami?nonce=${nonce}&sid=${encodeURIComponent(sid)}&issued=${encodeURIComponent(issued)}`, { cache: 'no-store' });
    if (!res.ok) return false;
    const body = (await res.json()) as { page?: string };
    return proofMatches(sig, nonce, body.page);
  } catch { return false; }
}
