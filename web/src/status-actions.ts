import { GIT_MAC_TOOLS, type CheckView } from '../../src/shared/api.ts';
import type { Key } from '../../src/shared/i18n/t.ts';

/**
 * What the button of each notice in Estado does. Never anything behind the user's back
 * (spec 8): a page that explains how to install, a terminal with the command typed and waiting for
 * Enter, the place in Ajustes where it is set, a copy of the command, or turning a setting on.
 */
export type StatusAction =
  | { kind: 'link'; label: Key; href: string }
  | { kind: 'terminal'; label: Key; command: string }
  | { kind: 'settings'; label: Key; section: string }
  | { kind: 'copy'; label: Key; text: string }
  | { kind: 'notify'; label: Key }
  | { kind: 'routines'; label: Key };

/** Where each program says how to install it: the project's own pages. */
export const INSTALL_PAGES = {
  node: 'https://nodejs.org/en/download',
  claude: 'https://code.claude.com/docs/en/setup',
  git: 'https://git-scm.com/downloads',
  gh: 'https://cli.github.com/',
  rclone: 'https://rclone.org/downloads/',
} as const;

/** Commands, not sentences: the same in every language. */
const GH_LOGIN = 'gh auth login';
const NODE_PTY = 'npm install node-pty';
const LIBSECRET = 'sudo apt install libsecret-tools';

export interface Where {
  /** Battuta runs on a server (Ajustes › Servidor exists). */
  server: boolean;
  /** The commands to set the commits' author, with words to replace (in the page's language). */
  gitAuthorCommand: string;
}

/** The button of a check that is not right, or null when Battuta can do nothing useful about it. */
/**
 * Whether a failing check is a problem of Estado. git counts only with Control de versiones on:
 * the Office profile works without it (the history and the @ list say what they miss), so there it
 * is shown as information, with how to get it, not as a warning.
 */
export const isRequired = (c: CheckView, vcsOn: boolean): boolean => c.required && (c.id !== 'git' || vcsOn);

/** Opens Apple's installer of the command line tools (git comes with them). A command: the same in every language. */
const MAC_TOOLS = 'xcode-select --install';

export function checkAction(c: CheckView, w: Where): StatusAction | null {
  if (c.ok) return null;
  switch (c.id) {
    case 'node': return { kind: 'link', label: 'status.actGetNode', href: INSTALL_PAGES.node };
    case 'claude': return { kind: 'link', label: 'status.actGetClaude', href: INSTALL_PAGES.claude };
    // A Mac with only the system's stand-in: Apple's installer of the command line tools, which bring git.
    case 'git': return c.detail === GIT_MAC_TOOLS ? { kind: 'terminal', label: 'status.actInstallTerminal', command: MAC_TOOLS } : { kind: 'link', label: 'status.actGetGit', href: INSTALL_PAGES.git };
    case 'gitAuthor': return w.server ? { kind: 'settings', label: 'status.actSetAuthorServer', section: 'server' } : { kind: 'terminal', label: 'status.actSetAuthor', command: w.gitAuthorCommand };
    // Installed but signed out: sign in, in the terminal. Not installed: how to install it.
    case 'gh': return c.detail === 'signed-out' ? { kind: 'terminal', label: 'status.actGhLogin', command: GH_LOGIN } : { kind: 'link', label: 'status.actGetGh', href: INSTALL_PAGES.gh };
    // Without node-pty there is no terminal to type it in: it is copied.
    case 'terminal': return { kind: 'copy', label: 'status.actCopyCommand', text: NODE_PTY };
    case 'rclone': return { kind: 'link', label: 'status.actGetRclone', href: INSTALL_PAGES.rclone };
    // libsecret on a Linux desktop; a server keeps its keys in its environment, and other systems have their own store.
    case 'secrets': return c.detail === 'libsecret' && !w.server ? { kind: 'terminal', label: 'status.actInstallTerminal', command: LIBSECRET } : null;
  }
  return null;
}

/** «Arrancar con la sesión del equipo», when it is not installed and can be. */
export function autostartAction(installed: boolean, command: string | null): StatusAction | null {
  return installed || !command ? null : { kind: 'terminal', label: 'status.actInstallTerminal', command };
}

/** Avisos, when they are not on: the same switch as Ajustes › Avisos. */
export function notifyAction(state: 'ask' | 'on' | 'off'): StatusAction | null {
  return state === 'on' ? null : { kind: 'notify', label: 'status.actNotify' };
}
