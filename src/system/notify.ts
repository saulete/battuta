import { execFile } from 'node:child_process';
import { withoutSecrets } from './exec.ts';

/**
 * A native notification from the operating system, for when no Battuta tab is open (spec 6).
 * No shell: the text goes as an argument. Silently does nothing where no tool is available.
 */
export interface NativeCommand {
  program: string;
  args: string[];
  env?: Record<string, string | undefined>;
}

/** How the command is started: the OS's own way by default; the tenancy's launcher in the app. */
export type NotifyLauncher = (c: NativeCommand) => void | Promise<unknown>;

/** The system's notification command on `platform`: a program, never a shell. */
export function notificationCommand(title: string, body: string, platform: NodeJS.Platform = process.platform): NativeCommand {
  if (platform === 'darwin') {
    const script = 'on run argv\ndisplay notification (item 2 of argv) with title (item 1 of argv)\nend run';
    // '--' so a title starting with '-' is never read as an osascript option.
    return { program: 'osascript', args: ['-e', script, '--', title, body] };
  }
  if (platform === 'win32') {
    const ps = `$t=$env:BATTUTA_NOTIFY_TITLE;$b=$env:BATTUTA_NOTIFY_BODY;[Windows.UI.Notifications.ToastNotificationManager,Windows.UI.Notifications,ContentType=WindowsRuntime]>$null;` +
      `$x=[Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02);` +
      `$n=$x.GetElementsByTagName('text');$n.Item(0).AppendChild($x.CreateTextNode($t))>$null;$n.Item(1).AppendChild($x.CreateTextNode($b))>$null;` +
      `[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('Battuta').Show([Windows.UI.Notifications.ToastNotification]::new($x))`;
    // The text goes through the environment: arguments after -Command would be parsed as code. And
    // without Battuta's own keys, as every program Battuta starts (spec 2).
    return { program: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', ps], env: { ...withoutSecrets(process.env), BATTUTA_NOTIFY_TITLE: title, BATTUTA_NOTIFY_BODY: body } };
  }
  return { program: 'notify-send', args: ['--app-name=Battuta', '--', title, body] };
}

/**
 * Shows a notification. With `launch`, the command goes through it (the tenancy's launcher, who can
 * start programs as this person); otherwise this process starts it, fire and forget.
 */
export function notifyNative(title: string, body: string, opts: { launch?: NotifyLauncher; platform?: NodeJS.Platform } = {}): void {
  const c = notificationCommand(title, body, opts.platform);
  const launch = opts.launch;
  if (launch) {
    try { void Promise.resolve(launch(c)).catch(() => {}); } catch { /* a launcher that cannot start it */ }
    return;
  }
  execFile(c.program, c.args, { windowsHide: true, env: c.env ?? withoutSecrets() }, () => {});
}
