import { spawn } from 'node:child_process';
import { posix } from 'node:path';
import { pathToFileURL } from 'node:url';
import { withoutSecrets } from './exec.ts';

/** Opens a URL in the default browser, without a shell. BATTUTA_NO_BROWSER=1 prints it instead (headless). */
export function openUrl(url: string): void {
  if (process.env.BATTUTA_NO_BROWSER) {
    console.log(url);
    return;
  }
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [url]] :
    process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] :
    ['xdg-open', [url]];
  const child = spawn(cmd, args as string[], { stdio: 'ignore', detached: true, env: withoutSecrets() });
  child.on('error', () => {});
  child.unref();
}

/**
 * «Abrir» (spec 6): a document with the system's own app (Vista Previa on the Mac), without a
 * shell, with the absolute path as the only argument. The caller has already checked the file.
 */
export function openWithSystem(abs: string): Promise<void> {
  const [cmd, args] =
    process.platform === 'darwin' ? ['open', [abs]] :
    // Not explorer.exe (it splits its command line on commas) nor `cmd /c start` (a shell).
    process.platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', abs]] :
    ['xdg-open', [abs]];
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args as string[], { stdio: 'ignore', detached: true, windowsHide: true, shell: false, env: withoutSecrets() });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

/**
 * One program to run, with its arguments in a list: never a shell. `verbatim`: on Windows, the
 * arguments go on the command line as they are, without Node's quoting (explorer parses its own).
 */
export interface RevealCommand { cmd: string; args: string[]; verbatim?: boolean }

/**
 * «Mostrar en el Finder / en el Explorador» (spec 6): the commands that show a file selected in
 * the system's file manager, tried in order until one works. Mac: `open -R`. Windows: `explorer
 * /select,"path"`, one argument passed verbatim: Node would quote the whole argument because of
 * the space every copy's name has, and explorer then misreads it; unquoted, a comma in the path
 * ends it. A Windows path cannot hold a `"`, so the quotes cannot be closed early. Linux: the
 * FileManager1 interface over D-Bus (Nautilus, Dolphin, Nemo, Caja, Thunar…) with the file as a URI, its commas
 * escaped because dbus-send splits an array on them; without it, the file's folder opens.
 */
export function revealCommands(abs: string, platform: NodeJS.Platform = process.platform): RevealCommand[] {
  if (platform === 'darwin') return [{ cmd: 'open', args: ['-R', abs] }];
  if (platform === 'win32') return [{ cmd: 'explorer.exe', args: [`/select,"${abs}"`], verbatim: true }];
  const uri = pathToFileURL(abs).href.replace(/,/g, '%2C');
  return [
    {
      cmd: 'dbus-send',
      args: ['--session', '--print-reply', '--dest=org.freedesktop.FileManager1', '--type=method_call', '/org/freedesktop/FileManager1',
        'org.freedesktop.FileManager1.ShowItems', `array:string:${uri}`, 'string:'],
    },
    { cmd: 'xdg-open', args: [posix.dirname(abs)] },
  ];
}

/**
 * Runs a reveal command and says whether it worked: on the Mac and Linux, by its exit code;
 * explorer answers 1 even when it worked, so on Windows starting it is enough.
 */
function runReveal({ cmd, args, verbatim }: RevealCommand): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: 'ignore', windowsHide: true, shell: false, windowsVerbatimArguments: verbatim === true, env: withoutSecrets() });
    const timer = setTimeout(() => { child.kill(); resolve(false); }, 10_000);
    child.once('error', () => { clearTimeout(timer); resolve(false); });
    if (cmd === 'explorer.exe') child.once('spawn', () => { clearTimeout(timer); child.unref(); resolve(true); });
    else child.once('exit', (code) => { clearTimeout(timer); resolve(code === 0); });
  });
}

/** Shows the file in the system's file manager: the first command that works (`revealCommands`). */
export async function revealInFileManager(abs: string, o: { platform?: NodeJS.Platform; run?: (c: RevealCommand) => Promise<boolean> } = {}): Promise<void> {
  const run = o.run ?? runReveal;
  for (const c of revealCommands(abs, o.platform)) if (await run(c)) return;
  throw new Error('reveal-failed');
}
