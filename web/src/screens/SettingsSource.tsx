import { appState, t } from '../store.ts';

/**
 * Ajustes › Acerca de: where to get the source of the version that is running (AGPL §13), the
 * same on a desktop, a server and a phone. The address comes from the server (package.json's
 * `repository`); without one there is no link.
 */
export function SourceLink() {
  const tr = t.value;
  const s = appState.value;
  if (!s?.source) return null;
  return (
    <a class="ds-btn ds-btn--link" href={s.source} target="_blank" rel="noopener noreferrer" aria-label={tr('settings.sourceCodeLabel', { version: s.version })}>
      {tr('settings.sourceCode')}
    </a>
  );
}
