import type { Lang } from '../shared/i18n/t.ts';
import { themeColorMetas } from '../shared/app-colors.ts';
import { MANIFEST_PATH } from './manifest.ts';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * The page shell, the same for everyone: it holds no secret. The app signs in by itself. The manifest
 * and the icons let a browser install it as an application (spec 4).
 */
export function appHtml(opts: { lang: Lang; theme: string; version?: string }): string {
  const v = opts.version ? `?v=${encodeURIComponent(opts.version)}` : '';
  return `<!doctype html>
<html lang="${opts.lang}" data-theme="${esc(opts.theme)}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>Battuta</title>
<link rel="manifest" href="${MANIFEST_PATH}">
<link rel="icon" href="/favicon-32.png" sizes="32x32" type="image/png">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
${themeColorMetas(opts.theme).map((m) => `<meta name="theme-color" content="${m.content}"${m.media ? ` media="${m.media}"` : ''}>`).join('\n')}
<link rel="stylesheet" href="/assets/app.css${v}">
</head>
<body>
<div id="app"></div>
<script type="module" src="/assets/app.js${v}"></script>
</body>
</html>
`;
}

/** Strict content policy (spec 4): no inline script, nothing from outside. The email body has a
 *  route and response policy of its own, so the page never allows remote images. */
export const CSP = `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; frame-src blob: 'self'; media-src blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`;
/** The CSP with this port's WebSocket named too (older Safari does not count ws: as 'self'), and the
 * public address's when Battuta is reached from outside (BATTUTA_PUBLIC_URL). */
export const cspFor = (port: number, publicOrigin?: string) => CSP.replace(
  "connect-src 'self'",
  `connect-src 'self' ws://127.0.0.1:${port}${publicOrigin ? ` ${publicOrigin.replace(/^https:/, 'wss:')}` : ''}`,
);
