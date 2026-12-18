/**
 * The shapes in which providers list their models (spec 6): Ollama's `/api/tags` and `/api/show`,
 * OpenRouter's list, an OpenAI-shaped `/v1/models`, Gemini's and a plain generic list. The HTTP
 * calls are here, with no knowledge of Battuta: the caller passes the scale it uses and the fetch
 * function, so this file can be read and tested on its own.
 */
export type Catalog = 'ollama' | 'openrouter' | 'generic' | 'openai' | 'google';

/** What this file returns: the same shape `ProviderModel` has, without importing it. */
export interface CatalogModel { id: string; name: string; efforts: string[]; effortsKnown: boolean }

/** Battuta's scale of effort levels, and how a provider's own names are put on it. */
export interface CatalogHelpers { efforts: readonly string[]; onScale: (values: string[]) => string[] }

export type CatalogCall = (url: string, key: string | null, init: { method?: string; body?: unknown; anthropic?: boolean; keyHeader?: string }) => Promise<unknown>;
export interface CatalogProvider { baseUrl: string }

/** The provider's own list, in the shape its catalogue gives; its errors as they come. */
export function catalogModels(catalog: Catalog, p: CatalogProvider, key: string | null, call: CatalogCall, helpers: CatalogHelpers, openAiModelsUrl?: string): Promise<CatalogModel[]> {
  return catalog === 'ollama' ? ollamaModels(p, key, call, helpers)
    : catalog === 'openrouter' ? openRouterModels(p, key, call, helpers)
      : catalog === 'openai' ? openAiModels(p, key, call, openAiModelsUrl)
        : catalog === 'google' ? googleModels(p, key, call) : genericModels(p, key, call, helpers);
}

async function ollamaModels(p: CatalogProvider, key: string | null, call: CatalogCall, helpers: CatalogHelpers): Promise<CatalogModel[]> {
  const tags = await call(`${p.baseUrl}/api/tags`, key, { anthropic: false }) as { models?: { name?: unknown }[] };
  const names = (tags.models ?? []).map((m) => String(m.name ?? '')).filter(Boolean).slice(0, 200);
  const out: CatalogModel[] = [];
  // Six at a time: one /api/show per model says whether it uses tools and how it thinks.
  for (let i = 0; i < names.length; i += 6) {
    const batch = await Promise.all(names.slice(i, i + 6).map(async (name) => {
      try {
        const s = await call(`${p.baseUrl}/api/show`, key, { method: 'POST', body: { model: name }, anthropic: false }) as { capabilities?: unknown; thinking?: { values?: unknown } };
        const caps = Array.isArray(s.capabilities) ? s.capabilities.map(String) : [];
        if (caps.length && !caps.includes('tools')) return null; // Claude Code needs tools
        const values = Array.isArray(s.thinking?.values) ? s.thinking!.values.map(String) : [];
        return { id: name, name, efforts: caps.includes('thinking') ? helpers.onScale(values) : [], effortsKnown: true };
      } catch {
        return { id: name, name, efforts: [], effortsKnown: false };
      }
    }));
    for (const m of batch) if (m) out.push(m);
  }
  return out;
}

async function openRouterModels(p: CatalogProvider, key: string | null, call: CatalogCall, helpers: CatalogHelpers): Promise<CatalogModel[]> {
  const r = await call(`${p.baseUrl}/v1/models`, key, { anthropic: false }) as { data?: { id?: unknown; name?: unknown; supported_parameters?: unknown; reasoning?: { supported_efforts?: unknown } | null }[] };
  return (r.data ?? []).flatMap((m) => {
    const params = Array.isArray(m.supported_parameters) ? m.supported_parameters.map(String) : [];
    if (!m.id || !params.includes('tools')) return [];
    const named = Array.isArray(m.reasoning?.supported_efforts) ? helpers.onScale(m.reasoning!.supported_efforts.map(String)) : null;
    const efforts = named ?? (params.includes('reasoning') ? [...helpers.efforts] : []);
    return [{ id: String(m.id), name: String(m.name ?? m.id), efforts, effortsKnown: named !== null || !params.includes('reasoning') }];
  }).slice(0, 1000);
}

/** An OpenAI-shaped list: `/v1/models` under its address, the key as a bearer. */
async function openAiModels(p: CatalogProvider, key: string | null, call: CatalogCall, url = `${p.baseUrl}/v1/models`): Promise<CatalogModel[]> {
  const r = await call(url, key, { anthropic: false }) as { data?: { id?: unknown }[] };
  return (r.data ?? []).filter((m) => m.id).map((m) => ({ id: String(m.id), name: String(m.id), efforts: [], effortsKnown: false })).slice(0, 500);
}

/** Gemini's list: the key in its own header, never in the address. */
async function googleModels(p: CatalogProvider, key: string | null, call: CatalogCall): Promise<CatalogModel[]> {
  const r = await call(`${p.baseUrl}/v1beta/models`, key, { anthropic: false, keyHeader: 'x-goog-api-key' }) as { models?: { name?: unknown; displayName?: unknown; supportedGenerationMethods?: unknown }[] };
  return (r.models ?? []).filter((m) => typeof m.name === 'string' && Array.isArray(m.supportedGenerationMethods) && m.supportedGenerationMethods.includes('generateContent'))
    .map((m) => { const id = String(m.name).replace(/^models\//, ''); return { id, name: String(m.displayName ?? id), efforts: [], effortsKnown: false }; }).slice(0, 500);
}

async function genericModels(p: CatalogProvider, key: string | null, call: CatalogCall, helpers: CatalogHelpers): Promise<CatalogModel[]> {
  const r = await call(`${p.baseUrl}/v1/models`, key, {}) as { data?: { id?: unknown; display_name?: unknown }[] };
  return (r.data ?? []).filter((m) => m.id).map((m) => ({ id: String(m.id), name: String(m.display_name ?? m.id), efforts: [...helpers.efforts], effortsKnown: false })).slice(0, 500);
}
