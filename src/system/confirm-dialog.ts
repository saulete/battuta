import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { withoutSecrets } from './exec.ts';
import type { T } from '../shared/i18n/t.ts';

/**
 * The system's own question on this machine's screen, for «Entrar en este equipo» (spec 4).
 *
 * Only fixed text and four digits reach it, never anything from the request. Each program is named
 * by its full path and never through a shell; the text goes as an argument (macOS, Linux) or in the
 * environment (Windows), never inside a script; markup is off (zenity) or impossible (no `<` or `&`
 * in the texts); the default button is «No». Only an explicit «Permitir» is a yes: an error, a
 * closed window, the time out or an answer that is not understood is a no.
 */
export type DialogAnswer = 'allow' | 'deny' | 'timeout' | 'unavailable';
export interface DialogTexts { title: string; message: string; allow: string; deny: string }
export type DialogKind = 'osascript' | 'powershell' | 'zenity' | 'kdialog';
export interface DialogCommand { kind: DialogKind; program: string; args: string[]; env?: NodeJS.ProcessEnv }

/** How long the question waits for an answer; the program closes itself or is killed then. */
export const DIALOG_SECONDS = 45;

export interface DialogPlace {
  platform: NodeJS.Platform;
  env: Record<string, string | undefined>;
  /** Whether a program is at that full path. */
  exists: (path: string) => boolean;
}

const DIGITS = /^[0-9]{4}$/;

/** The question's words in Battuta's language, with the four digits; null for anything but four digits. */
export function dialogTexts(t: T, digits: string, platform: NodeJS.Platform): DialogTexts | null {
  if (!DIGITS.test(digits)) return null;
  const texts = {
    title: 'Battuta',
    message: t(platform === 'win32' ? 'localSignIn.dialog.messageWindows' : 'localSignIn.dialog.message', { digits }),
    allow: t('localSignIn.dialog.allow'),
    deny: t('localSignIn.dialog.deny'),
  };
  // Fixed texts, checked once more: nothing a dialog could read as markup.
  return Object.values(texts).some((s) => /[<>&]/.test(s)) ? null : texts;
}

// The texts arrive as arguments (`argv`), never written into the script; the pressed button is told
// apart by comparing with the «Permitir» argument itself.
const MAC_SCRIPT = [
  'on run argv',
  'activate',
  `set r to display dialog (item 1 of argv) with title (item 4 of argv) buttons {item 3 of argv, item 2 of argv} default button 1 cancel button 1 giving up after ${DIALOG_SECONDS} with icon caution`,
  'if gave up of r then return "timeout"',
  'if button returned of r is (item 2 of argv) then return "allow"',
  'return "deny"',
  'end run',
].join('\n');

const WIN_SCRIPT = [
  'Add-Type -AssemblyName System.Windows.Forms',
  '$r=[System.Windows.Forms.MessageBox]::Show($env:BATTUTA_DIALOG_MESSAGE,$env:BATTUTA_DIALOG_TITLE,[System.Windows.Forms.MessageBoxButtons]::YesNo,[System.Windows.Forms.MessageBoxIcon]::Question,[System.Windows.Forms.MessageBoxDefaultButton]::Button2,[System.Windows.Forms.MessageBoxOptions]::DefaultDesktopOnly)',
  "if($r -eq [System.Windows.Forms.DialogResult]::Yes){'allow'}else{'deny'}",
].join(';');

/** Where Linux keeps its programs; a full path, never a search of PATH. */
const LINUX_DIRS = ['/usr/bin', '/bin', '/usr/local/bin', '/run/current-system/sw/bin'];

/** The PowerShell of the system folder; null without the folder's variable (never a guessed drive). */
export function powershellPath(env: Record<string, string | undefined>): string | null {
  const root = env.SystemRoot ?? env.SYSTEMROOT;
  return root ? `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe` : null;
}

/** The program that asks on `platform`, or null where none can (no program, no graphical desktop). */
export function dialogCommand(tx: DialogTexts, p: DialogPlace): DialogCommand | null {
  if (p.platform === 'darwin') {
    const program = '/usr/bin/osascript';
    // '--' so a text starting with '-' is never read as an option.
    return p.exists(program) ? { kind: 'osascript', program, args: ['-e', MAC_SCRIPT, '--', tx.message, tx.allow, tx.deny, tx.title], env: withoutSecrets(p.env) } : null;
  }
  if (p.platform === 'win32') {
    const program = powershellPath(p.env);
    if (!program || !p.exists(program)) return null;
    return {
      kind: 'powershell', program, args: ['-NoProfile', '-NonInteractive', '-Command', WIN_SCRIPT],
      env: { ...withoutSecrets(p.env), BATTUTA_DIALOG_TITLE: tx.title, BATTUTA_DIALOG_MESSAGE: tx.message },
    };
  }
  if (p.platform === 'linux') {
    if (!p.env.DISPLAY && !p.env.WAYLAND_DISPLAY) return null;
    const find = (name: string) => LINUX_DIRS.map((d) => `${d}/${name}`).find((f) => p.exists(f));
    const zenity = find('zenity');
    if (zenity) {
      return {
        kind: 'zenity', program: zenity, env: withoutSecrets(p.env),
        args: ['--question', '--no-markup', '--default-cancel', '--title', tx.title, '--text', tx.message, '--ok-label', tx.allow, '--cancel-label', tx.deny, '--timeout', String(DIALOG_SECONDS)],
      };
    }
    const kdialog = find('kdialog');
    // warningyesno: its «No» is the default.
    if (kdialog) return { kind: 'kdialog', program: kdialog, env: withoutSecrets(p.env), args: ['--title', tx.title, '--warningyesno', tx.message, '--yes-label', tx.allow, '--no-label', tx.deny] };
  }
  return null;
}

/** Whether this machine can show the question at all (the button is offered only then). */
export function dialogAvailable(p: Omit<DialogPlace, 'exists'> & { exists?: DialogPlace['exists'] }): boolean {
  return dialogCommand({ title: 'Battuta', message: '0000', allow: 'y', deny: 'n' }, { ...p, exists: p.exists ?? existsSync }) !== null;
}

export interface DialogRun { code: number | null; stdout: string; stderr: string; timedOut: boolean; aborted: boolean }

/** What the program's end means. Only an explicit yes is a yes. */
export function readDialog(kind: DialogKind, r: DialogRun): DialogAnswer {
  if (r.aborted) return 'deny';
  if (r.timedOut) return 'timeout';
  if (kind === 'osascript' || kind === 'powershell') {
    if (r.code === 0) {
      const out = r.stdout.trim();
      return out === 'allow' ? 'allow' : out === 'timeout' ? 'timeout' : 'deny';
    }
    // osascript's «cancel button» ends with -128: the person said no.
    if (kind === 'osascript' && /\(-128\)/.test(r.stderr)) return 'deny';
    return 'unavailable';
  }
  if (r.code === 0) return 'allow';
  // GTK and Qt also end with 1 when they cannot reach the display: that is no dialog, not a no.
  if (r.code === 1) return /cannot open display|could not connect to display|cannot connect to X server|failed to open display/i.test(r.stderr) ? 'unavailable' : 'deny';
  if (kind === 'zenity' && r.code === 5) return 'timeout';
  return 'unavailable';
}

export type DialogRunner = (c: DialogCommand, o: { signal: AbortSignal; timeoutMs: number }) => Promise<DialogRun>;

const runDialog: DialogRunner = (c, o) => new Promise((done) => {
  execFile(c.program, c.args, { windowsHide: false, timeout: o.timeoutMs, signal: o.signal, env: c.env ?? withoutSecrets() }, (err, stdout, stderr) => {
    const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
    const aborted = o.signal.aborted;
    const timedOut = !aborted && !!e?.killed;
    done({ code: e ? (typeof e.code === 'number' ? e.code : null) : 0, stdout: String(stdout), stderr: String(stderr), timedOut, aborted });
  });
});

/** Shows the question and waits for it; `signal` closes it (the page went away, Battuta closes). */
export async function showConfirmDialog(tx: DialogTexts, o: Partial<DialogPlace> & { signal?: AbortSignal; run?: DialogRunner } = {}): Promise<DialogAnswer> {
  const c = dialogCommand(tx, { platform: o.platform ?? process.platform, env: o.env ?? process.env, exists: o.exists ?? existsSync });
  if (!c) return 'unavailable';
  const signal = o.signal ?? new AbortController().signal;
  try {
    // A little longer than the dialog's own time out: the ones that cannot close themselves are killed.
    return readDialog(c.kind, await (o.run ?? runDialog)(c, { signal, timeoutMs: (DIALOG_SECONDS + 2) * 1000 }));
  } catch {
    return 'unavailable';
  }
}
