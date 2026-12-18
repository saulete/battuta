/**
 * The colours of an installed Battuta window (spec 4): the accent at the end of the mark's gradient,
 * and the window bar, which is the page's own surface in each theme (web/src/design/tokens.css:
 * --brand-accent and --brand-surface).
 * One icon for both themes: white on the gradient reads on a light and on a dark dock.
 */
export const APP_COLORS = { accent: '#2F5BEA', light: '#FFFFFF', dark: '#171A21' } as const;

/** The theme-color meta tags for a theme: one colour when chosen, both by media query for «como el sistema». */
export function themeColorMetas(theme: string): { content: string; media?: string }[] {
  if (theme === 'light') return [{ content: APP_COLORS.light }];
  if (theme === 'dark') return [{ content: APP_COLORS.dark }];
  return [
    { content: APP_COLORS.light, media: '(prefers-color-scheme: light)' },
    { content: APP_COLORS.dark, media: '(prefers-color-scheme: dark)' },
  ];
}
