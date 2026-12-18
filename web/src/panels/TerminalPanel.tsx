import { useEffect, useRef, useState } from 'preact/hooks';
import { t, appState } from '../store.ts';
import { Button, StatusBadge } from '../design/primitives.tsx';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { sessionHeader } from '../api.ts';
import { userActed } from '../user-acted.ts';
import { TERMINAL_CLOSE, TERMINAL_LIMITS, TERMINAL_MAX_N } from '../../../src/shared/terminal.ts';
import type { AskFn } from '../terminal-ask.ts';

/**
 * Terminal (spec 6): one shell, in the folder of the project or the session; a project or session
 * may have several, by number (TerminalTabs). xterm.js is loaded when it opens. The page
 * session goes in the first WebSocket message, never in the URL.
 */
/** A command, not a sentence: the same in every language. */
const INSTALL = 'npm install node-pty';

/** Why the server opened no shell, by how it closed the socket. */
function refusal(code: number, reason: string, kind: 'session' | 'project' | 'home'): Key | null {
  if (code === TERMINAL_CLOSE.notFound) return 'terminal.notHere';
  // The app has no terminal command to sign in again with: its icon.
  if (code === TERMINAL_CLOSE.signedOut) return appState.value?.capabilities?.install === 'app' ? 'terminal.signedOutApp' : 'terminal.signedOut';
  if (code === TERMINAL_CLOSE.forbidden) return 'terminal.forbidden';
  if (code === TERMINAL_CLOSE.busy) return 'terminal.busy';
  if (code === TERMINAL_CLOSE.limit) return reason === 'limit-all' ? 'terminal.limitAll' : kind === 'session' ? 'terminal.limitSession' : kind === 'project' ? 'terminal.limitProject' : 'terminal.limitHere';
  return null;
}

export function TerminalPanel({ kind, id, n = 1, place, prefill, onExit, onStatus, onBusy, registerAsk }: {
  /** `home` (id `me`): Estado's terminal, in the user's own folder. */
  kind: 'session' | 'project' | 'home'; id: string; /** «main» or the worktree, for the bar. */ place?: string;
  /** Which terminal of this place (1 to 9). */
  n?: number;
  /** A command typed once the shell is up, without Enter: the user reads it and runs it. */
  prefill?: string;
  /** The shell ended (exit, or the connection closed). */
  onExit?: () => void;
  /** Open, or ended (for its tab). */
  onStatus?: (s: 'open' | 'ended') => void;
  /** Its number is taken by another window: true when the caller gives it another one. */
  onBusy?: () => boolean;
  /** Gives the caller a way to ask what runs here before closing the tab. */
  registerAsk?: (ask: AskFn) => void;
}) {
  const tr = t.value;
  const box = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<'connecting' | 'open' | 'closed' | 'unavailable' | 'failed'>('connecting');
  const [detail, setDetail] = useState('');
  const [round, setRound] = useState(0);
  // Without a caller that numbers it (Estado), a number taken in another window steps up here.
  const [step, setStep] = useState({ from: n, by: 0 });
  const by = step.from === n ? step.by : 0;
  const number = n + by;
  // A terminal starts a shell: never because of the address alone (spec 4). Opened by
  // a click or a key in the page, it starts at once; opened from a link (#/status/gh, a session's
  // #/…/terminal), it waits for «Abrir la terminal».
  const [asked, setAsked] = useState(() => userActed.value);
  // «¿Qué corre aquí?» before closing: asked over the terminal's own socket.
  const wsRef = useRef<WebSocket | null>(null);
  const waiters = useRef(new Map<number, (name: string) => void>());
  const nextAsk = useRef(1);
  const askRef = useRef<AskFn>(async () => '');
  askRef.current = () => new Promise((resolve: (name: string) => void) => {
    const id = nextAsk.current++;
    if (wsRef.current?.readyState !== WebSocket.OPEN) { resolve(''); return; }
    waiters.current.set(id, resolve);
    wsRef.current.send(JSON.stringify({ type: 'ask-close', id }));
    setTimeout(() => { if (waiters.current.delete(id)) resolve(''); }, 1500);
  });
  useEffect(() => { registerAsk?.(() => askRef.current()); }, [registerAsk]);

  useEffect(() => {
    if (!asked) return;
    let disposed = false;
    let ws: WebSocket | null = null;
    let cleanup = () => {};
    void (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit')]);
      if (disposed || !box.current) return;
      const style = getComputedStyle(document.documentElement);
      const term = new Terminal({
        fontFamily: "'IBM Plex Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace", fontSize: Number.parseFloat(style.getPropertyValue('--s-text-meta')) || 12, lineHeight: 1.3, cursorBlink: true, scrollback: 5000,
        theme: { background: style.getPropertyValue('--code-bg').trim(), foreground: style.getPropertyValue('--code-text').trim() },
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      term.open(box.current);
      fit.fit();
      ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/terminal/${kind}/${id}/${number}`);
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => ws!.send(JSON.stringify({ session: sessionHeader(), cols: term.cols, rows: term.rows }));
      // The command goes in once the shell has gone quiet after its start (its prompt drawn), so it
      // reads it as typed. Never a line break: it waits for the user's Enter.
      const command = (prefill ?? '').replace(/[\r\n]+/g, ' ').trim();
      let typed = !command;
      let quiet: ReturnType<typeof setTimeout> | undefined;
      const type = () => {
        if (typed) return;
        clearTimeout(quiet);
        quiet = setTimeout(() => { if (typed) return; typed = true; if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'input', data: command })); }, 300);
      };
      // Once it said why it has no shell (or that the shell ended), the close that follows adds nothing.
      let told = false;
      wsRef.current = ws;
      ws.onmessage = (e) => {
        if (typeof e.data === 'string') {
          const m = JSON.parse(e.data) as { type: string; detail?: string; id?: number; name?: string };
          if (m.type === 'process' && typeof m.id === 'number') { waiters.current.get(m.id)?.(m.name ?? ''); waiters.current.delete(m.id); return; }
          if (m.type === 'ready') { setState('open'); onStatus?.('open'); term.focus(); }
          else if (m.type === 'unavailable') { told = true; setState('unavailable'); setDetail(m.detail ?? ''); }
          else if (m.type === 'failed') { told = true; setState('failed'); setDetail(m.detail ?? ''); }
          else if (m.type === 'exit') { told = true; setState('closed'); onStatus?.('ended'); onExit?.(); }
          return;
        }
        term.write(new Uint8Array(e.data as ArrayBuffer));
        type();
      };
      ws.onclose = (e) => {
        if (disposed) return;
        // Taken in another window: the caller moves it to a free number (and this effect runs again).
        if (e.code === TERMINAL_CLOSE.busy) {
          if (onBusy) { if (onBusy()) return; }
          else if (number < TERMINAL_MAX_N) { setStep({ from: n, by: by + 1 }); return; }
        }
        if (told) return;
        const why = refusal(e.code, e.reason, kind);
        if (why) { setDetail(tr(why, { max: e.reason === 'limit-all' ? TERMINAL_LIMITS.total : TERMINAL_LIMITS.perScope })); setState('failed'); return; }
        setState('closed');
        onStatus?.('ended');
      };
      const input = term.onData((d) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'input', data: d })); });
      const resized = term.onResize(({ cols, rows }) => { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'resize', cols, rows })); });
      const ro = new ResizeObserver(() => { try { fit.fit(); } catch { /* hidden */ } });
      ro.observe(box.current);
      cleanup = () => { clearTimeout(quiet); ro.disconnect(); input.dispose(); resized.dispose(); ws?.close(); term.dispose(); };
    })().catch((e: unknown) => { setState('failed'); setDetail(e instanceof Error ? e.message : ''); });
    return () => { disposed = true; cleanup(); };
  }, [kind, id, number, round, prefill, asked]);

  return (
    <div class="terminal-panel">
      <div class="terminal-bar">
        <StatusBadge title={tr('terminal.shellHint')}>{tr('terminal.shellIn', { place: place ?? 'main' })}</StatusBadge>
        <span class="spacer" />
        <span class="term-note" title={tr('terminal.hint', { max: TERMINAL_LIMITS.perScope })}>{tr('terminal.lifetime')}</span>
      </div>
      {!asked && (
        <div class="banner" role="status">
          <span>{tr('terminal.waiting')}</span>
          <Button variant="primary" size="sm" onClick={() => setAsked(true)}>{tr('terminal.open')}</Button>
        </div>
      )}
      {state === 'unavailable' && <div class="banner" role="status"><span>{tr('terminal.unavailable')}</span><code class="mono">{INSTALL}</code>{detail && <span class="meta">{tr('terminal.inFolder', { dir: detail })}</span>}</div>}
      {(state === 'closed' || state === 'failed') && (
        <div class="banner" role="status">
          <span>{tr(state === 'closed' ? 'terminal.closed' : 'terminal.failed')}</span>
          {state === 'failed' && detail && <span class="meta">{detail}</span>}
          <Button size="sm" onClick={() => { setState('connecting'); setRound((r) => r + 1); }}>{tr('terminal.again')}</Button>
        </div>
      )}
      <div class="terminal-box" ref={box} />
    </div>
  );
}
