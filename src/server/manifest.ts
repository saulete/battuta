import { makeT, type Lang } from '../shared/i18n/t.ts';
import { APP_COLORS } from '../shared/app-colors.ts';
import type { IconShape } from './app-icon.ts';

export const MANIFEST_PATH = '/manifest.webmanifest';

/** Every icon Battuta serves, by path (spec 4): the manifest's three, iOS's home-screen one and the tab's. */
export const ICONS: Record<string, { size: number; shape: IconShape }> = {
  '/icon-192.png': { size: 192, shape: 'any' },
  '/icon-512.png': { size: 512, shape: 'any' },
  '/icon-maskable-512.png': { size: 512, shape: 'maskable' },
  '/apple-touch-icon.png': { size: 180, shape: 'full' },
  '/favicon-32.png': { size: 32, shape: 'tab' },
};

/**
 * The web app manifest that lets a browser install Battuta in its own window (spec 4). The same
 * for everyone, like the page shell: name, icons, colours and the home page, never a token, a
 * session or a one-time code. The window opens `/` and signs in exactly as a tab does.
 */
export function webManifest(opts: { lang: Lang; theme: string }) {
  const t = makeT(opts.lang);
  const colour = opts.theme === 'dark' ? APP_COLORS.dark : APP_COLORS.light;
  return {
    id: '/',
    name: t('app.name'),
    short_name: t('app.name'),
    description: t('install.description'),
    lang: opts.lang,
    dir: 'ltr',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    background_color: colour,
    theme_color: colour,
    icons: Object.entries(ICONS).filter(([, i]) => i.shape === 'any' || i.shape === 'maskable').map(([src, i]) => ({
      src, sizes: `${i.size}x${i.size}`, type: 'image/png', purpose: i.shape,
    })),
  };
}
