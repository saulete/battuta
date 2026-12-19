import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { appState, t } from '../store.ts';
import { BannerBar, Button } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { showToast } from '../toast.ts';
import { FolderPicker } from '../components/FolderPicker.tsx';
import { INSTALL_PROBLEMS, type AppsView, type InstallProblem } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';

type Tr = (key: Key, vars?: Record<string, string | number>) => string;

/** The apps as the server has them after a change (the copies and what waits for a restart). */
export function receiveApps(apps: AppsView): void {
  const now = appState.value;
  if (now) appState.value = { ...now, apps };
}

/** What a refused install, update or removal says, in plain words: the server's code and its sentence. */
export function installProblemText(e: unknown, tr: Tr): string {
  const body = e instanceof ApiError ? (e.body as { error?: InstallProblem; vars?: Record<string, string | number> } | null) : null;
  const code = body?.error;
  const vars = body?.vars ?? {};
  if (!code || !KNOWN.has(code)) return tr('modules.installProblem.failed');
  const key = code === 'already' && vars.how === 'named' ? 'alreadyNamed' : code;
  return tr(`modules.installProblem.${key}` as Key, vars);
}

const KNOWN: ReadonlySet<string> = new Set(INSTALL_PROBLEMS);

/** The line that says the apps changed and wait for a restart, with the prepared restart where the page can start it. */
export function AppsPendingRestart({ restart }: { restart: 'relaunch' | 'server-restart' | null | undefined }): VNode {
  const tr = t.value;
  const go = async () => { if (restart) try { await api.prepareRestart(restart); } catch { showToast(tr('modules.installProblem.failed')); } };
  return (
    <BannerBar tone="amber" icon="alert" action={restart ? <Button type="button" onClick={() => void go()}>{tr('modules.restart')}</Button> : undefined}>
      {tr(restart ? 'modules.pending' : 'modules.pendingSelf')}
    </BannerBar>
  );
}

/**
 * «Instalar aplicación»: the warning first (installing is trusting its code), then the folder, chosen
 * with the folder browser of this machine (a path can be pasted there too). The server reads it as the
 * start would and copies it; what is wrong is said here, at once.
 */
export function AppInstallBlock(): VNode {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const take = async (folder: string) => {
    setBusy(true);
    setProblem(null);
    try {
      const r = await api.installApp(folder);
      receiveApps(r.apps);
      setOpen(false);
      showToast(tr('modules.installed', { name: r.names?.[appState.value?.lang === 'en' ? 'en' : 'es'] ?? r.id }));
    } catch (e) { setProblem(installProblemText(e, tr)); } finally { setBusy(false); }
  };
  if (!open) return <div class="st-line"><Button type="button" onClick={() => setOpen(true)}>{tr('modules.install')}</Button></div>;
  return (
    <>
      <BannerBar tone="amber" icon="alert"><strong>{tr('modules.installWarnTitle')}</strong> {tr('modules.installWarn')}</BannerBar>
      <p class="meta">{tr('modules.installHow')}</p>
      <div class="st-line">
        <Button variant="primary" type="button" ariaHaspopup="dialog" disabled={busy} onClick={() => setPicking(true)}>{tr('modules.installPick')}</Button>
        <Button type="button" disabled={busy} onClick={() => { setOpen(false); setProblem(null); }}>{tr('modules.installCancel')}</Button>
      </div>
      <p class="meta" role="status" aria-live="polite">{busy ? tr('modules.installing') : ''}</p>
      {problem && <BannerBar tone="red" role="alert">{problem}</BannerBar>}
      {picking && (
        <div onClick={(e) => e.stopPropagation()}>
          <FolderPicker start={null} onClose={() => setPicking(false)} onPick={(p) => { setPicking(false); void take(p); }} />
        </div>
      )}
    </>
  );
}
