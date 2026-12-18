/** How a command is started: the file, its arguments, and whether the system takes them as they are. */
export interface Invocation {
  file: string;
  args: string[];
  /** Windows: the arguments already form the command line, with nothing added around them. */
  windowsVerbatimArguments?: boolean;
}

/**
 * One argument for cmd.exe: quoted when it has a space, a quote or a character cmd reads. `%` and
 * `!` are not escaped: the arguments are Battuta's own (`npm ci`, `--no-audit`), never a user's,
 * so there is nothing cmd could expand. If an argument ever comes from outside, escape them here
 * first.
 */
const cmdArg = (arg: string): string => (/[\s"&|<>^()]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg);

/**
 * A command as it is started. On Windows a `.cmd`/`.bat` is not an executable: cmd.exe reads it as
 * a script. With `shell: true`, Node quotes the whole line but not the executable, so a path such
 * as `C:\Program Files\nodejs\npm.cmd` (where Node installs on Windows) is cut at its first space.
 * Run cmd.exe itself, with the executable quoted inside the line the way `cmd /s /c`
 * takes it: `"<exe>" <args>`, the whole thing between the quotes cmd strips.
 */
export function cmdInvocation(file: string, args: string[], platform: NodeJS.Platform = process.platform, comspec = process.env.ComSpec): Invocation {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(file)) return { file, args };
  const rest = args.length ? ` ${args.map(cmdArg).join(' ')}` : '';
  return {
    file: comspec || 'cmd.exe',
    args: ['/d', '/s', '/c', `""${file.replace(/"/g, '""')}"${rest}"`],
    windowsVerbatimArguments: true,
  };
}
