import { allProviders } from '../models.ts';

/**
 * A model's line with its provider in a lower voice (the Oficina filter): «Claude · Opus 5.5», where
 * «Claude» is dimmed; inside «Por defecto (Claude · Opus 5.5)» too. Only a provider's whole name at the
 * start or right after «(» is dimmed; the rest reads as it is.
 */
export function ModelText({ text }: { text: string }) {
  const names = ['Claude', 'OpenCode', ...allProviders.value.flatMap((p) => [p.name, p.id])].filter(Boolean);
  const at = names
    .map((n) => ({ n, i: text.startsWith(`${n} · `) ? 0 : text.indexOf(`(${n} · `) >= 0 ? text.indexOf(`(${n} · `) + 1 : -1 }))
    .filter((x) => x.i >= 0)
    .sort((a, b) => a.i - b.i || b.n.length - a.n.length)[0];
  if (!at) return <span class="model-text">{text}</span>;
  return (
    <span class="model-text">
      {text.slice(0, at.i)}<span class="model-provider">{at.n}</span>{text.slice(at.i + at.n.length)}
    </span>
  );
}
