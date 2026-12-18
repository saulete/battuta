import type { StartupCode } from '../shared/api.ts';

/**
 * What a failed launch or turn means, from structured fields first and the message last. The stderr
 * tail (`detail`) is never read here: it is shown only under «Detalle», and a regex over it would
 * turn a harmless log line into an engine failure. `engine-*` codes never come from here: they are
 * preflight's (the resolver), so a runtime spawn error stays `generic` (and launch retries it once).
 */
export interface ClassifyInput {
  source: 'launch' | 'assistant' | 'result' | 'provider';
  message?: string | null;
  /** The stderr tail; kept for the caller, never matched here. */
  detail?: string | null;
  apiStatus?: number | null;
  failureReason?: string | null;
  /** ProviderError.code: no-key, unreachable, rejected, redirect, no-models, secrets. */
  providerCode?: string | null;
  model?: string | null;
  /** `claude` or a provider id. */
  provider?: string | null;
  name?: string | null;
  claudeAuth?: 'account' | 'key';
}

export interface Classified {
  code: StartupCode;
  vars?: Record<string, string>;
  retryable?: boolean;
}

const isProvider = (i: ClassifyInput) => !!i.provider && i.provider !== 'claude';

function nameOf(i: ClassifyInput): string | null {
  return i.name ?? (isProvider(i) ? i.provider! : null);
}

function varsOf(i: ClassifyInput, withModel = true): Record<string, string> | undefined {
  const v: Record<string, string> = {};
  const name = nameOf(i);
  if (name) v.name = name;
  if (withModel && i.model) v.model = i.model;
  return Object.keys(v).length ? v : undefined;
}

function authCode(i: ClassifyInput): Classified {
  return { code: isProvider(i) ? 'provider-key' : i.claudeAuth === 'key' ? 'claude-key' : 'no-credentials', ...(varsOf(i, false) ? { vars: varsOf(i, false)! } : {}) };
}

function modelCode(i: ClassifyInput, withModel = true): Classified {
  const vars = varsOf(i, withModel);
  return { code: 'model-unavailable', ...(vars ? { vars } : {}) };
}

function limitCode(i: ClassifyInput): Classified {
  // The plan limit is Claude's; another provider's is that provider's own, said by its name.
  if (!isProvider(i)) return { code: 'limit' };
  const vars = varsOf(i, false);
  return { code: 'provider-limit', ...(vars ? { vars } : {}) };
}

function unreachable(i: ClassifyInput): Classified {
  const vars = varsOf(i, false);
  return { code: 'provider-unreachable', ...(vars ? { vars } : {}) };
}

function generic(i: ClassifyInput): Classified {
  const vars = varsOf(i);
  return { code: 'generic', ...(vars ? { vars } : {}) };
}

export function classifyStartupError(i: ClassifyInput): Classified | null {
  // 1. The provider's own code (ProviderError), never guessed from a translated sentence.
  switch (i.providerCode) {
    case 'no-key': return authCode(i);
    case 'unreachable': return unreachable(i);
    case 'redirect': return unreachable(i);
    case 'no-models': return modelCode(i, false);
    case 'not-found': return modelCode(i);
    case 'rejected': return generic(i);
    case 'secrets': return null;
    default: break;
  }

  // 2. The structured reason the stream gave.
  const reason = (i.failureReason ?? '').toLowerCase();
  if (reason) {
    if (reason.includes('auth') || reason.includes('login') || reason.includes('unauthorized')) return authCode(i);
    if (reason.includes('rate') || reason.includes('limit') || reason.includes('quota')) return limitCode(i);
    if (reason.includes('model') && (reason.includes('not_found') || reason.includes('not found') || reason.includes('invalid') || reason.includes('unavailable'))) return modelCode(i);
    if (reason.includes('api_error') || reason.includes('server') || reason.includes('overload')) return unreachable(i);
  }

  // 3. The HTTP status, when the result or the assistant message brought one.
  if (typeof i.apiStatus === 'number') {
    if (i.apiStatus === 401 || i.apiStatus === 403) return authCode(i);
    if (i.apiStatus === 404) return modelCode(i);
    if (i.apiStatus === 429) return limitCode(i);
    if (i.apiStatus >= 500) return unreachable(i);
  }

  // 4. The message, in this order (model before 404-free text, limit before a generic 429 mention).
  const message = i.message ?? '';
  if (!message) return null;
  // A container's copy of the SDK that is not there: generic, so the session says what
  // Estado says (downloading, or could not download), never «Claude cannot be reached».
  if (message.startsWith('claude-sdk:')) return generic(i);
  if (/\bmodel\b[^\n]*(not found|does not exist|not available|unknown)|model_not_found|invalid model/i.test(message)) return modelCode(i);
  if (/usage limit|rate limit|quota|credit balance|\b429\b/i.test(message)) return limitCode(i);
  if (/invalid api key|authentication_error|unauthorized|please run \/login|not logged in|\b401\b|\b403\b/i.test(message)) return authCode(i);
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|fetch failed|socket hang up|network/i.test(message)) return unreachable(i);

  // A binary that is being updated: one retry at launch, and never an engine-* code.
  if (i.source === 'launch' && /\b(ENOENT|ETXTBSY)\b/.test(message)) return { code: 'generic', retryable: true };
  return generic(i);
}
