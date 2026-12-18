/**
 * A service the person adds by hand that speaks OpenAI's own API, for OpenCode (spec 6). The rules
 * are pure: the base address the person typed, and the block OpenCode needs to reach it. Its name in
 * OpenCode never leaves that configuration: Battuta keeps its own id in its views and model refs.
 */
/** The package OpenCode uses for a service that is not one of its own: it comes inside OpenCode. */
const OPENAI_COMPATIBLE = '@ai-sdk/openai-compatible';

export interface OpenAiAddress {
  /** The base the models and the short question hang from, without a trailing slash. */
  baseUrl: string;
  /** It had no path, so `/v1` was added: the page says so. */
  addedV1: boolean;
}

/**
 * The service's base URL, as its documentation gives it: usually ending in `/v1`. An address with
 * no path is taken to be the root of an OpenAI-compatible service, so `/v1` is added; a path the
 * person wrote is kept as it is. A trailing slash and a query are dropped, because a path is added
 * to it.
 */
export function openAiAddress(input: string): OpenAiAddress {
  const url = new URL(input.trim());
  const path = url.pathname.replace(/\/+$/, '');
  url.pathname = path === '' ? '/v1' : path;
  url.search = '';
  url.hash = '';
  return { baseUrl: url.href.replace(/\/$/, ''), addedV1: path === '' };
}

/** OpenCode's configuration for one provider, as `Providers.opencodeLaunch` returns it. */
export interface OpencodeProviderConfig {
  provider: string;
  config: { provider: Record<string, unknown>; enabled_providers: string[] };
}

/**
 * Its name in OpenCode: never the person's name as a raw id, and never one of OpenCode's own
 * providers (`openai`, `opencode`, the models.dev ids). Battuta prefixes its own id, and `idFor`
 * takes it back, so the page and the sessions always show the person's name.
 */
export const opencodeProviderName = (id: string, prefix = 'battuta-'): string => `${prefix}${id}`;

/** The block OpenCode needs: OpenAI-compatible, its base URL, its key only if there is one, its models. */
export function openAiOpencodeConfig(p: { id: string; name: string; baseUrl: string; models: readonly string[] }, key: string | null, prefix = 'battuta-'): OpencodeProviderConfig {
  const provider = opencodeProviderName(p.id, prefix);
  return {
    provider,
    config: {
      provider: {
        [provider]: {
          npm: OPENAI_COMPATIBLE,
          name: p.name,
          options: { baseURL: p.baseUrl, ...(key ? { apiKey: key } : {}) },
          models: Object.fromEntries(p.models.map((m) => [m, { name: m }])),
        },
      },
      enabled_providers: [provider],
    },
  };
}
