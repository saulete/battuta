import { signal } from '@preact/signals';
import { themeColorMetas } from '../../src/shared/app-colors.ts';
import { isStandalone } from './standalone.ts';

/**
 * Battuta as an application (spec 4). Chrome and Edge offer their own «Instalar» through the
 * `beforeinstallprompt` event; the page keeps it for the button in Ajustes › Apariencia. Safari,
 * phones and the rest install from the browser's menu, so the page only says where.
 */
export interface InstallPromptEvent extends Event {
  prompt(): Promise<unknown>;
}

/** The browser's install offer, while it stands (it can be shown once). */
export const installPrompt = signal<InstallPromptEvent | null>(null);

export type InstallWay = 'installed' | 'prompt' | 'ios' | 'android' | 'firefox' | 'chromium' | 'safari' | 'other';

export interface BrowserEnv {
  ua: string;
  /** The page runs in an installed window (display-mode standalone, or iOS's navigator.standalone). */
  standalone: boolean;
  /** The browser has offered its own install button. */
  canPrompt: boolean;
  /** navigator.maxTouchPoints: an iPad says it is a Mac. */
  touchPoints: number;
}

/** How this browser installs Battuta, from what it says of itself. */
export function installWay(env: BrowserEnv): InstallWay {
  if (env.standalone) return 'installed';
  if (env.canPrompt) return 'prompt';
  const ua = env.ua;
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && env.touchPoints > 1)) return 'ios';
  if (/Android/.test(ua)) return 'android';
  if (/Firefox\//.test(ua)) return 'firefox';
  if (/Edg\/|Chrome\/|Chromium\//.test(ua)) return 'chromium';
  if (/Safari\//.test(ua)) return 'safari';
  return 'other';
}

export function browserEnv(): BrowserEnv {
  return {
    ua: navigator.userAgent,
    standalone: isStandalone(window),
    canPrompt: installPrompt.value !== null,
    touchPoints: navigator.maxTouchPoints ?? 0,
  };
}

/**
 * Keeps the browser's install offer for Ajustes instead of its own mini bar, and drops it once
 * Battuta is installed. Called once, early: the event may come right after the page loads.
 */
export function listenForInstall(win: Window): void {
  win.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    installPrompt.value = e as InstallPromptEvent;
  });
  win.addEventListener('appinstalled', () => { installPrompt.value = null; });
}

/** Shows the browser's install dialog; the offer is spent whatever the answer. */
export async function promptInstall(): Promise<void> {
  const e = installPrompt.value;
  if (!e) return;
  installPrompt.value = null;
  await e.prompt().catch(() => {});
}

/** The window bar's colour follows the theme chosen on the page, as the server's shell set it at load. */
let applied: string | null = null;
export function setThemeColor(theme: string): void {
  if (theme === applied) return;
  applied = theme;
  for (const m of document.head.querySelectorAll('meta[name="theme-color"]')) m.remove();
  for (const { content, media } of themeColorMetas(theme)) {
    const m = document.createElement('meta');
    m.name = 'theme-color';
    m.content = content;
    if (media) m.setAttribute('media', media);
    document.head.append(m);
  }
}
