import { t } from './store.ts';
import { catalog } from './catalog.ts';
import { allProviders, labelOf, sessionModelRef } from './models.ts';
import { CLAUDE, parseRef, slugName } from '../../src/shared/models.ts';

/*
 * Models as people read them (the Oficina filter), apart from models.ts so that its logic loads
 * without the page.
 */
/** What a model is shown as (the Oficina filter): its provider in a lower voice, the model by its name. */
export interface ShownModel { provider: string; name: string | null; isDefault: boolean }

/**
 * «opus-5.5» → «Opus 5.5», «claude-fable-5-2» → «Fable 5.2», «claude-3-5-sonnet-20241022» → «3.5 Sonnet»:
 * a slug as it reads, without the family's prefix or a release date.
 */
const prettyModel = (slug: string): string => {
  const v = slug.replace(/^claude-/, '').replace(/-\d{8}$/, '').replace(/(\d)-(\d)/g, '$1.$2');
  return v.replace(/-/g, ' ').replace(/(^|\s)([a-z])/g, (_, s: string, c: string) => s + c.toUpperCase());
};

/** A provider's name: Claude, OpenCode, or the one given in Ajustes › Asistentes y proveedores. */
export const providerName = (id: string): string => (id === CLAUDE ? 'Claude' : id === 'opencode' ? 'OpenCode' : allProviders.value.find((p) => p.id === id)?.name ?? id);

/**
 * The name of today's default, from what the catalog says of it («Opus 5.5 · Best for…», «Use the
 * default model (currently Sonnet 5)…»): a family and its version, or nothing rather than a sentence.
 */
const defaultNamed = (description: string): string | null => /\b([A-Z][a-z]+ \d+(?:\.\d+)?)\b/.exec(description.split('·')[0] ?? '')?.[1] ?? null;

/** A Claude model by the catalog's own name when it lists it («Opus (1M context)»), else by its slug. */
const claudeName = (slug: string): string => {
  const listed = catalog.value.models.find((m) => m.value !== 'default' && slugName(m.displayName) === slug);
  return listed ? listed.displayName : prettyModel(slug);
};

/**
 * The model a reference (or, without one, what the process says it runs, of `provider`) is shown as.
 * No reference and nothing said: Claude Code's default, named after what the catalog says it is
 * today, so a change of default is seen without anything to update.
 */
export function shownModel(ref: string | null, live?: string | null, provider: string = CLAUDE): ShownModel {
  if (!ref && !live) {
    const d = catalog.value.models.find((m) => m.value === 'default');
    return { provider: 'Claude', name: d ? defaultNamed(d.description) : null, isDefault: true };
  }
  if (ref && parseRef(ref).provider === CLAUDE && parseRef(ref).model === 'default') return shownModel(null);
  // What a compatible provider's process says it runs: its provider, never Claude.
  if (!ref && live) {
    const r = sessionModelRef({ model: live, modelRef: null, provider: provider || CLAUDE });
    if (r && parseRef(r).provider !== CLAUDE) return shownModel(r);
  }
  const label = labelOf(ref, live);
  const cut = label.indexOf('/');
  if (cut < 0) return { provider: 'Claude', name: prettyModel(label), isDefault: false };
  const p = label.slice(0, cut);
  const model = label.slice(cut + 1);
  return { provider: providerName(p), name: p === CLAUDE ? claudeName(model) : model, isDefault: false };
}

/** The same, as one line: «Claude · Opus 5.5», «Por defecto (Claude · Opus 5.5)». */
export function shownModelText(ref: string | null, live?: string | null, provider?: string): string {
  const m = shownModel(ref, live, provider);
  const named = m.name ? `${m.provider} · ${m.name}` : m.provider;
  return m.isDefault ? t.value('modelMenu.defaultNamed', { model: named }) : named;
}
