import { useEffect, useState } from 'preact/hooks';
import { t, appState } from '../store.ts';
import { Button, Input } from '../design/primitives.tsx';
import { api, ApiError, errorCodeOf, passkeyAvailable, signOut, type PasskeyView, type ServerView } from '../api.ts';
import { showToast } from '../toast.ts';
import { askConfirm } from '../confirm.ts';
import { lossLine, withLoss } from '../restart-loss.ts';
import { dayTime } from '../routines.ts';
import { waitGroups } from '../self-update.ts';
import { restartViewOpen } from '../components/RestartPrepDialog.tsx';
import { GithubAuthorButton } from '../components/GithubAuthor.tsx';
import { isOn } from '../modules.ts';

export const showsGitAuthor = (): boolean => isOn('vcs');

const lang = () => appState.value?.lang ?? 'es';
const failed = () => showToast(t.value('files.failed', { detail: '' }));
const PACKAGE_NAME = /^[a-z0-9][a-z0-9+.-]{0,62}$/;

/** A default name for the passkey of this device: what the browser says it runs on. */
function deviceName(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Mac OS X|Macintosh/.test(ua)) return 'Mac';
  if (/Windows/.test(ua)) return 'Windows';
  return 'Linux';
}

/**
 * Adding or removing a passkey asks for a sign-in from the last minutes (spec 4): the page says why
 * and offers to sign in again, which leaves this session and shows the lock screen.
 */
const askSignInAgain = () => {
  const tr = t.value;
  askConfirm({ title: tr('server.signInAgainTitle'), body: tr('server.signInAgainBody'), action: tr('server.signInAgain'), onYes: () => signOut() });
};

function Passkeys() {
  const tr = t.value;
  const [list, setList] = useState<PasskeyView[] | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.passkeys().then(setList, () => setList([]));
  useEffect(() => { void load(); }, []);
  const add = async () => {
    setBusy(true);
    try {
      const p = await api.addPasskey(deviceName());
      if (p) { showToast(tr('server.passkeyAdded')); await load(); }
    } catch (e) {
      if (errorCodeOf(e) === 'sign-in-again') askSignInAgain();
      else showToast(e instanceof ApiError && e.status === 409 ? tr('server.passkeysFull') : tr('server.passkeyFailed'));
    } finally { setBusy(false); }
  };
  const remove = (p: PasskeyView) => askConfirm({
    title: tr('server.removePasskeyTitle', { name: p.name }), body: tr('server.removePasskeyBody'), action: tr('settings.remove'), danger: true,
    onYes: async () => {
      try { await api.removePasskey(p.id); } catch (e) {
        if (errorCodeOf(e) === 'sign-in-again') askSignInAgain(); else failed();
        return;
      }
      await load();
    },
  });
  return (
    <>
      <span class="label st-sub">{tr('server.passkeys')}</span>
      <span class="meta">{tr('server.passkeysIntro')}</span>
      {list && list.length > 0 && (
        <div class="panel st-list">
          {list.map((p) => (
            <div key={p.id} class="st-row">
              <span class="grow">{p.name}</span>
              <span class="meta">{tr('server.passkeyDates', { created: dayTime(lang(), p.createdAt), used: p.lastUsedAt ? dayTime(lang(), p.lastUsedAt) : tr('server.never') })}</span>
              <Button variant="ghost" class="danger-ghost" type="button" onClick={() => remove(p)}>{tr('settings.remove')}</Button>
            </div>
          ))}
        </div>
      )}
      <div class="st-line">
        <Button type="button" disabled={busy || !window.PublicKeyCredential} onClick={() => void add()}>{tr('server.addPasskey')}</Button>
      </div>
      {!window.PublicKeyCredential && <span class="meta">{tr('server.noWebAuthn')}</span>}
      <span class="meta">{tr('server.passkeysRecovery')}</span>
    </>
  );
}

/** «Cerrar sesión en todos los dispositivos»: every page session ends, this one too (spec 4). */
function OpenSessions() {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  const ask = () => askConfirm({
    title: tr('server.signOutEverywhereTitle'), body: tr('server.signOutEverywhereBody'), action: tr('server.signOutEverywhereAction'), danger: true,
    onYes: async () => {
      setBusy(true);
      try { await api.signOutEverywhere(); } catch { setBusy(false); failed(); return; }
      signOut();
    },
  });
  return (
    <>
      <span class="label st-sub">{tr('server.sessions')}</span>
      <span class="meta">{tr('server.sessionsIntro')}</span>
      <div class="st-line">
        <Button variant="danger" type="button" ariaHaspopup="dialog" disabled={busy} onClick={ask}>{tr('server.signOutEverywhere')}</Button>
      </div>
    </>
  );
}

/** How people sign in here: the passkeys where there are any, and closing every open session. */
function SignIn() {
  const [offer, setOffer] = useState<{ enabled: boolean; signOutAll?: boolean } | null>(null);
  useEffect(() => { void passkeyAvailable().then(setOffer); }, []);
  if (!offer) return null;
  return (
    <>
      {offer.enabled && <Passkeys />}
      {offer.signOutAll && <OpenSessions />}
    </>
  );
}

function SystemPrograms({ view, setView }: { view: ServerView; setView: (v: ServerView) => void }) {
  const tr = t.value;
  const [name, setName] = useState('');
  const [restarting, setRestarting] = useState(false);
  const save = async (packages: string[]) => {
    try { setView(await api.saveSystemPackages(packages)); } catch { failed(); }
  };
  const add = async () => {
    const n = name.trim().toLowerCase();
    if (!PACKAGE_NAME.test(n)) { showToast(tr('server.badPackage')); return; }
    setName('');
    if (!view.packages.includes(n)) await save([...view.packages, n]);
  };
  const state = (n: string): string => {
    const s = view.status;
    if (s?.installed.includes(n)) return tr('server.installed');
    if (s?.requested.includes(n) && s.failed.includes(n)) return tr('server.failedInstall');
    return tr('server.atRestart');
  };
  const pending = view.packages.some((n) => !view.status?.installed.includes(n));
  const groups = waitGroups(tr, view.waitingFor ?? []);
  // Something would be cut: «Reiniciar ya» says what, like the update does (a /loop never ends alone).
  const restartAnyway = async () => askConfirm({
    title: tr('selfUpdate.restartTitle'),
    body: withLoss(tr('selfUpdate.restartBody', { list: groups.map((g) => g.line).join('; ') }), await lossLine()),
    action: tr('selfUpdate.restartNow'), danger: true,
    onYes: () => restart(true),
  });
  const restart = async (force = false) => {
    setRestarting(true);
    try { await api.restartServer(force); } catch (e) {
      setRestarting(false);
      showToast(e instanceof ApiError && e.status === 409 ? tr('server.busy') : tr('files.failed', { detail: '' }));
      return;
    }
    // The container stops and starts again; the page comes back when Battuta answers.
    const start = Date.now();
    const poll = async () => {
      const ok = await fetch('/api/passkeys/available').then((r) => r.ok, () => false);
      if (ok && Date.now() - start > 5000) location.reload();
      else setTimeout(() => void poll(), 3000);
    };
    setTimeout(() => void poll(), 5000);
  };
  return (
    <>
      <span class="label st-sub">{tr('server.programs')}</span>
      <span class="meta">{tr('server.programsIntro')}</span>
      {view.packages.length > 0 && (
        <div class="panel st-list">
          {view.packages.map((n) => (
            <div key={n} class="st-row">
              <span class="mono grow">{n}</span>
              <span class="meta">{state(n)}</span>
              <Button variant="ghost" class="danger-ghost" type="button" onClick={() => void save(view.packages.filter((x) => x !== n))}>{tr('settings.remove')}</Button>
            </div>
          ))}
        </div>
      )}
      <form class="st-line" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <Input class="mono st-grow" value={name} placeholder={tr('server.packagePlaceholder')} aria-label={tr('server.packagePlaceholder')} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        <Button type="submit" disabled={!name.trim()}>{tr('server.addPackage')}</Button>
      </form>
      {view.status && view.status.invalid.length > 0 && <span class="meta">{tr('server.invalidPackages', { names: view.status.invalid.join(' ') })}</span>}
      <div class="st-line">
        {appState.value?.restartPrep?.kind === 'drain' ? null : appState.value?.restartPrep
          ? <Button type="button" ariaHaspopup="dialog" onClick={() => { restartViewOpen.value = true; }}>{tr('restartPrep.title')}</Button>
          : <Button type="button" disabled={restarting || view.busy} onClick={() => void restart()}>{tr(restarting ? 'server.restarting' : 'server.restartNow')}</Button>}
        <span class="meta">{tr(view.busy ? 'server.busy' : pending ? 'server.restartPending' : 'server.restartHint')}</span>
      </div>
      {view.busy && groups.length > 0 && (
        <>
          <div class="panel st-list">
            {groups.map((g) => (
              <div key={g.key} class="st-row">
                <span class={`dot ${g.asking ? 'dot-yours' : 'dot-running'}`} aria-hidden="true" />
                <span class="grow">{g.line}</span>
              </div>
            ))}
          </div>
          <div class="st-line">
            {/* Spec 5: the sessions stop at a safe point and go on after it; «Reiniciar ya» cuts them. */}
            <Button variant="primary" type="button" disabled={restarting} onClick={() => void api.prepareRestart('server-restart').catch(() => showToast(tr('files.failed', { detail: '' })))}>{tr('restartPrep.prepare')}</Button>
            <Button variant="danger" type="button" disabled={restarting} onClick={() => void restartAnyway()}>{tr('selfUpdate.restartNow')}</Button>
          </div>
        </>
      )}
    </>
  );
}

function GitAuthor({ view, setView }: { view: ServerView; setView: (v: ServerView) => void }) {
  const tr = t.value;
  const [name, setName] = useState(view.gitAuthor?.name ?? '');
  const [email, setEmail] = useState(view.gitAuthor?.email ?? '');
  const changed = name.trim() !== (view.gitAuthor?.name ?? '') || email.trim() !== (view.gitAuthor?.email ?? '');
  const save = async () => {
    try { setView(await api.saveGitAuthor(name.trim(), email.trim())); showToast(tr('server.gitAuthorSaved')); } catch { showToast(tr('server.gitAuthorBad')); }
  };
  if (!showsGitAuthor()) return null;
  return (
    <>
      <span class="label st-sub">{tr('server.gitAuthor')}</span>
      <span class="meta">{tr(view.gitAuthor ? 'server.gitAuthorIntro' : 'server.gitAuthorMissing')}</span>
      <form class="st-line" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <Input class="st-grow" value={name} placeholder={tr('server.gitName')} aria-label={tr('server.gitName')} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
        <Input class="st-grow" type="email" value={email} placeholder={tr('server.gitEmail')} aria-label={tr('server.gitEmail')} onInput={(e) => setEmail((e.target as HTMLInputElement).value)} />
        <Button type="submit" disabled={!changed || !name.trim() || !email.trim()}>{tr('status.save')}</Button>
        {/* Only fills the fields: «Guardar» saves, and they can be changed first. */}
        <GithubAuthorButton onAuthor={(a) => { setName(a.name); setEmail(a.email); }} />
      </form>
    </>
  );
}

/** Ajustes › Servidor (spec 6, server phase): passkeys and open sessions, commit author and the system programs list. */
export function ServerSection() {
  const [view, setView] = useState<ServerView | null>(null);
  // What a restart would cut changes as sessions work: looked at again every few seconds.
  useEffect(() => {
    const load = () => api.server().then(setView, () => {});
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, []);
  if (!view) return null;
  return (
    <section class="st-section">
      <SignIn />
      <GitAuthor view={view} setView={setView} />
      {view.container && <SystemPrograms view={view} setView={setView} />}
    </section>
  );
}
