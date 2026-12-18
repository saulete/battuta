import { useState } from 'preact/hooks';
import { appState, t } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { showToast } from '../toast.ts';
import { safeDetail, isBlocking, runStartupAction, startupActions, startupLine, warningLine, type StartupAction } from '../startup.ts';
import type { StartupCode, StartupView } from '../../../src/shared/api.ts';

/**
 * The start-up line, in the same words in Estado, the chat and the session banner.
 * The raw engine text is only under «Detalle», already redacted.
 */
export function StartupNotice({ view, code, vars, detail, sessionId, where = 'chat', onTerminal }: {
  view: StartupView | null;
  code: StartupCode;
  vars?: Record<string, string>;
  detail?: string | null;
  sessionId?: string;
  where?: 'status' | 'chat' | 'session';
  /** Estado's terminal, which types the command (the page only copies it). */
  onTerminal?: (command: string) => void;
}) {
  const tr = t.value;
  const [open, setOpen] = useState(false);
  // While an action runs its button waits, so a second press sends nothing more.
  const [running, setRunning] = useState<number | null>(null);
  const line = startupLine(view, code, vars);
  // Keys only from variables: the plain line says who adds them; the variables, folded here.
  const shown = detail ?? (code === 'key-env-only' ? tr('startup.state.keyEnvOnlyDetail') : null);
  const actions = startupActions(view, code, where, sessionId);
  // Estado with another assistant ready: Claude Code not set up is a plain line, not an alarm.
  const quiet = where === 'status' && !!view?.block && appState.value?.blocked === false;
  const run = (a: StartupAction, i: number) => {
    if (a.kind === 'terminal' && onTerminal) { onTerminal(a.command); return; }
    if (running !== null) return;
    setRunning(i);
    void runStartupAction(a, sessionId).finally(() => setRunning(null));
  };
  return (
    <div class={`startup-notice ${where}`} role="status">
      <div class="startup-row">
        <span class={`dot ${quiet ? 'dot-idle' : isBlocking(code) || view?.block ? 'dot-yours' : view?.ready ? 'dot-ok' : 'dot-idle'}`} aria-hidden="true" />
        <span class="startup-text">{tr(line.key, line.vars)}</span>
        {actions.length > 0 && (
          <span class="startup-actions">
            {actions.map((a, i) => <Button key={`${a.kind}-${i}`} class="startup-action" variant={i === 0 ? 'primary' : undefined} type="button" ariaDisabled={running === i} onClick={() => run(a, i)}>{tr(a.label)}</Button>)}
          </span>
        )}
      </div>
      {view?.warnings?.length ? (
        <div class="startup-warns">
          {view.warnings.map((w, i) => { const l = warningLine(w); return <span key={`${w.code}-${i}`} class="meta" title={l.detail ? tr(l.detail.key, l.detail.vars) : undefined}>{tr(l.key, l.vars)}</span>; })}
        </div>
      ) : null}
      {shown ? (
        <details class="startup-detail" onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
          <summary>{tr(open ? 'startup.act.hideDetails' : 'startup.act.details')}</summary>
          <pre>{safeDetail(shown)}</pre>
          <Button type="button" onClick={() => void copyDetail(safeDetail(shown))}>{tr('startup.act.copyDetail')}</Button>
        </details>
      ) : (code === 'generic' || code === 'turn-failed') && where === 'chat' && sessionId ? (
        <span class="meta startup-nodetail">{tr('startup.noDetail')}</span>
      ) : null}
    </div>
  );
}

/** To paste in an issue or another session. Without a clipboard the text is already on screen to copy by hand. */
async function copyDetail(text: string): Promise<void> {
  try { await navigator.clipboard.writeText(text); showToast(t.value('startup.copied')); } catch { /* on screen, in the <pre> */ }
}
