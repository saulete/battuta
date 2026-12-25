import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../../system/store.ts';
import { keyHint, SecretError, type Secrets } from '../../system/secrets.ts';
import { CLAUDE, EFFORTS, PROVIDER_ID, onScale } from '../../shared/models.ts';
import { isLocalHost, safeAddress } from '../../shared/address.ts';
import type { PresetView, ProviderHealth, ProviderModel, ProviderView } from '../../shared/api.ts';
import type { AssistantId } from '../../shared/assistants.ts';
import type { TurnUsage } from '../../shared/events.ts';
import type { CostSource } from '../../shared/usage.ts';
import { CUSTOM, OPENAI_CUSTOM, PRESETS, type Preset } from './presets.ts';
import { catalogModels } from './catalogs.ts';
import { openAiAddress, openAiOpencodeConfig, opencodeProviderName, type OpencodeProviderConfig } from './openai.ts';

/**
 * Other providers (spec 6): Claude Code talks to any service that speaks the Claude (Anthropic)
 * API when a session gets its address, key and models as environment variables. providers.json keeps
 * what Battuta knows of each one; the key lives only in the secret store (spec 4).
 */

const Url = z.string().max(500).refine((u) => { try { const x = new URL(u); return x.protocol === 'https:' || x.protocol === 'http:'; } catch { return false; } });
const ModelId = z.string().min(1).max(200).regex(/^[^\s/][^\s]*$/);
const ProviderSchema = z.object({
  id: z.string().regex(PROVIDER_ID),
  preset: z.string().max(40),
  name: z.string().min(1).max(60),
  baseUrl: Url,
  fastModel: ModelId.optional(),
  models: z.array(ModelId).max(100).default([]),
  /** The last characters of the key, for «guardada (…a4f2)»: never the key. */
  keyHint: z.string().max(8).optional(),
  /** The origin (`https://host:port`) the saved key belongs to: never sent to another one. */
  keyOrigin: z.string().max(500).optional(),
});
type Provider = z.infer<typeof ProviderSchema>;
const FileSchema = z.object({ version: z.literal(1), providers: z.array(ProviderSchema).max(50) });

export const AddProviderSchema = z.object({
  preset: z.string().max(40),
  name: z.string().min(1).max(60).optional(),
  baseUrl: Url.optional(),
  key: z.string().max(1024).optional(),
  /**
   * Saved only if its model list answers. «Prepara Battuta» asks it for a service with no key, where
   * nothing typed can be wrong: it is running where Battuta runs or it is not. Ajustes does not, so
   * an address can still be changed after adding.
   */
  verify: z.literal(true).optional(),
});
export const EditProviderSchema = z.object({
  name: z.string().min(1).max(60).optional(),
  baseUrl: Url.optional(),
  key: z.string().max(1024).optional(),
  fastModel: ModelId.nullable().optional(),
  models: z.array(ModelId).max(100).optional(),
});

/** Every code a provider error can carry; the page shows each one as providers.error.<code>. */
export const PROVIDER_ERROR_CODES = ['bad-preset', 'exists', 'not-found', 'bad-name', 'bad-address', 'key-origin', 'no-key', 'secrets', 'secrets-env-only', 'secrets-locked', 'key-from-variable', 'unreachable', 'timeout', 'rejected', 'bad-key', 'redirect', 'other-assistant', 'other-address', 'unsupported'] as const;
export type ProviderErrorCode = typeof PROVIDER_ERROR_CODES[number];
/** «Probar»'s answer; `unverified`: the provider answers, but could not say whether the key is good. */
export type TestResult = { ok: true; unverified?: true } | { ok: false; error: string };
/** A direct completion: its text, the tokens the provider reported and what is known of its price. */
export interface ProviderAnswer { text: string; usage: TurnUsage | null; costUsd: number | null; costSource: CostSource }
export class ProviderError extends Error {
  readonly code: ProviderErrorCode;
  /** What the provider said, made safe and cut (its status, error type and message): never a key. */
  readonly detail?: string;
  /** The same reason, marked as the provider's own refusal for the short question's mapping. */
  readonly providerDetail?: string;
  constructor(code: ProviderErrorCode, detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
    if (detail) {
      this.detail = detail;
      this.providerDetail = detail;
    }
  }
}

/** `redirect: 'manual'`: a provider's answer is never followed elsewhere, so its key cannot travel to another origin. */
export type Fetch = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal; redirect?: 'manual' }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

const secretName = (id: string) => `provider.${id}`;
const slug = (name: string) => name.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
const CACHE_MS = 10 * 60_000;
const TIMEOUT_MS = 15_000;
/** Estado's check: kept five minutes, eight seconds to answer. */
const HEALTH_MS = 5 * 60_000;
const HEALTH_TIMEOUT_MS = 8_000;
/** Two failures closer than this are one: «Comprobar» right after opening Estado is not «twice». */
const FAIL_GAP_MS = 60_000;
/** The origin of an address, or null when it cannot be read. */
const originOf = (url: string): string | null => {
  try { return new URL(url).origin; } catch { return null; }
};
/**
 * A provider is reached over https, or over http only on this machine (Ollama and local gateways).
 * A user and a password in the address are refused: they would be kept in clear and the page would
 * get them back, and `fetch` refuses such an address anyway. The key belongs in the key store.
 */
function checkAddress(url: string): void {
  try {
    const u = new URL(url);
    if (u.username || u.password) throw new Error('credentials');
    safeAddress(url);
  } catch { throw new ProviderError('bad-address'); }
}
/** No route to the address at all: offline, or a name that does not exist. */
const NO_NETWORK = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'ENETDOWN', 'EHOSTUNREACH']);

/** A failed fetch, by what its cause says: never its message, never the address. */
function networkReason(e: unknown): 'timeout' | 'refused' | 'network' {
  const err = e as { name?: string; cause?: { code?: string } } | null;
  if (err?.name === 'TimeoutError' || err?.name === 'AbortError') return 'timeout';
  const code = err?.cause?.code ?? '';
  if (code === 'ECONNREFUSED') return 'refused';
  if (code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT') return 'timeout';
  return 'network';
}
const noNetwork = (e: unknown) => NO_NETWORK.has((e as { cause?: { code?: string } } | null)?.cause?.code ?? '');

/**
 * What a provider said when it refused a request: its HTTP status and its error type or message,
 * made plain (no control, no bidi, no HTML tags), cut to 300, and never with the key. An answer that
 * is not JSON is its own text, treated the same way.
 */
async function providerDetail(r: { status: number; text(): Promise<string> }, key: string | null): Promise<string> {
  let body = '';
  try { body = await r.text(); } catch { /* no body */ }
  let type = '';
  let message = '';
  try {
    const parsed = JSON.parse(body) as { error?: unknown; type?: unknown; message?: unknown };
    const err = parsed.error;
    if (typeof err === 'string') message = err;
    else if (err && typeof err === 'object') {
      const e = err as { type?: unknown; code?: unknown; message?: unknown; detail?: unknown };
      type = typeof e.type === 'string' ? e.type : typeof e.code === 'string' ? e.code : '';
      message = typeof e.message === 'string' ? e.message : typeof e.detail === 'string' ? e.detail : '';
    }
    if (!message && typeof parsed.message === 'string') message = parsed.message;
  } catch { message = body; }
  const text = `${r.status}${type ? ` ${type}` : ''}${message ? `: ${message}` : ''}`;
  return cleanProviderText(text, key) || String(r.status);
}

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A key the provider echoed, gone before anything else: whole, in any case, truncated, or as
 * base64. Then the body is made plain and the key is looked for again, because a newline, a control
 * or a tag may have split it.
 */
function hideSecret(text: string, key: string | null): string {
  if (!key) return text;
  const printable = `[\\x21-\\x7e]{0,${key.length}}`;
  const forms = [key, Buffer.from(key, 'utf8').toString('base64'), Buffer.from(key, 'utf8').toString('base64url')];
  let out = text;
  for (const form of forms) {
    out = out.replace(new RegExp(escapeRegExp(form), 'gi'), '***');
    const clean = form.replace(/=+$/, '');
    if (clean.length >= 8) out = out.replace(new RegExp(`${escapeRegExp(clean.slice(0, 8))}${printable}`, 'gi'), '***');
  }
  if (key.length >= 8) {
    out = out.replace(new RegExp(`${escapeRegExp(key.slice(0, 8))}${printable}`, 'gi'), '***');
    out = out.replace(new RegExp(`${printable}${escapeRegExp(key.slice(-8))}`, 'gi'), '***');
  }
  return out;
}

function cleanProviderText(value: string, key: string | null): string {
  let text = hideSecret(value.toWellFormed(), key);
  // Controls, line breaks, bidi and other invisibles go without a space, so a key split by one is
  // joined again; tags go too. Then the key is looked for once more and whitespace is collapsed.
  text = text
    .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2028\u2029\u2060-\u2069\ufeff]/g, '')
    .replace(/<[^>]{1,100}>/g, '');
  text = hideSecret(text, key).replace(/\s+/g, ' ').trim();
  return [...text].slice(0, 300).join('').trim();
}

export class Providers {
  private list: Provider[] = [];
  private readonly file: string;
  private cache = new Map<string, { at: number; models: ProviderModel[] }>();
  /** Estado's last check of each provider, in memory only; `noRoute`: it failed with no route at all. */
  private health = new Map<string, ProviderHealth & { noRoute?: boolean }>();
  private checking = new Map<string, { gen: number; run: Promise<ProviderHealth> }>();
  /** The «Probar» running for each provider: never two at once with its key. */
  private testing = new Map<string, Promise<TestResult>>();
  /** Bumped when a provider's address or key changes: a check of the old one is not kept for the new. */
  private gens = new Map<string, number>();
  private round: Promise<void> | null = null;

  /**
   * `online`: whether the machine has any network at all (Estado's offline rule). `opencode`: whether
   * OpenCode is tried: without it, its own providers are neither offered nor taken.
   */
  private readonly d: { home: string; secrets: Secrets; fetch?: Fetch; now?: () => number; online?: () => boolean; opencode?: () => boolean; version?: string };

  constructor(d: { home: string; secrets: Secrets; fetch?: Fetch; now?: () => number; online?: () => boolean; opencode?: () => boolean; version?: string }) {
    this.d = d;
    this.file = join(d.home, 'providers.json');
  }

  /** Battuta's own user agent, for the gateways that ask their clients to identify themselves. */
  private userAgent(): string { return `battuta/${this.d.version ?? '0.0.0'}`; }

  /** `restored`: the file came from a copy just now, and what it says of a key is of the one it had then. */
  async load(o: { restored?: boolean } = {}): Promise<void> {
    this.list = (await readJson(this.file, FileSchema, () => ({ version: 1 as const, providers: [] }))).providers;
    for (const p of this.list) if (o.restored || this.d.secrets.held?.(secretName(p.id))) { delete p.keyHint; delete p.keyOrigin; }
    // A key given by the environment (BATTUTA_SECRET_…, containers) also counts as saved.
    await Promise.all(this.list.filter((p) => !p.keyHint).map(async (p) => { const k = await this.key(p); if (k) p.keyHint = keyHint(k); }));
    // Only what is shown: a disk that refuses never stops the start.
    if (o.restored && this.list.length) await this.save().catch(() => {});
  }

  private save(): Promise<void> {
    return writeJsonAtomic(this.file, { version: 1, providers: this.list });
  }

  private now(): number { return this.d.now?.() ?? Date.now(); }

  /** Whom a preset serves here: OpenCode only while it is tried. */
  private servesOf(p: Preset | undefined): AssistantId[] {
    if (!p) return ['claude-code'];
    return p.assistants.filter((a) => a !== 'opencode' || this.d.opencode?.() === true);
  }

  presets(): PresetView[] {
    return Object.entries(PRESETS).filter(([, p]) => !p.byHand && this.servesOf(p).length)
      .map(([id, p]) => ({ id, name: p.name, baseUrl: p.baseUrl, needsKey: p.needsKey, flatRate: p.flatRate, keyUrl: p.keyUrl, assistants: this.servesOf(p) }));
  }

  /**
   * The «Otro» kinds that can be added now: «Otro compatible con Claude» always, and the
   * OpenAI-compatible one only while OpenCode is on, because it serves only OpenCode. The page shows
   * its buttons from this list, so it never works out by itself which assistant is on.
   */
  byHandPresets(): string[] {
    return [CUSTOM, ...Object.entries(PRESETS).filter(([, p]) => p.byHand && this.servesOf(p).length).map(([id]) => id)];
  }

  views(): ProviderView[] {
    return this.list.map((p) => this.view(p));
  }

  private view(p: Provider): ProviderView {
    const preset = PRESETS[p.preset];
    return {
      id: p.id, preset: p.preset, name: p.name, baseUrl: p.baseUrl, fastModel: p.fastModel ?? null, models: p.models,
      // A variable wins over a saved key: its hint is shown, worked out now and never kept.
      needsKey: preset ? preset.needsKey : true, keyOptional: preset?.keyOptional || undefined,
      keyHint: this.d.secrets.variableHint?.(secretName(p.id)) ?? p.keyHint ?? null, keySource: this.keySource(p), flatRate: preset?.flatRate ?? false, keyUrl: preset?.keyUrl ?? null,
      assistants: this.servesOf(preset),
      health: (() => { const h = this.health.get(p.id); if (!h) return null; const { noRoute: _, ...v } = h; return v; })(),
    };
  }

  /**
   * Where its key comes from: a valid `BATTUTA_SECRET_PROVIDER_<ID>` (it wins: a key typed in the page
   * would be ignored), one saved from the page, or none. An empty or malformed variable is no key.
   */
  private keySource(p: Provider): 'variable' | 'saved' | null {
    if (this.d.secrets.variableHint?.(secretName(p.id))) return 'variable';
    return p.keyHint ? 'saved' : null;
  }

  has(id: string): boolean { return this.list.some((p) => p.id === id); }

  /** The shape of a direct completion the provider speaks here; null: it has no short call. */
  apiOf(id: string): 'messages' | 'chat' | null {
    const p = this.list.find((x) => x.id === id);
    if (!p) return null;
    return p.preset === CUSTOM ? 'messages' : PRESETS[p.preset]?.api ?? null;
  }

  /** Flat-rate plans show tokens, not money (spec 6). */
  flatRate(id: string): boolean {
    const p = this.list.find((x) => x.id === id);
    return !!p && !!PRESETS[p.preset]?.flatRate;
  }

  /**
   * A provider on this machine (its address is local; in a container, also the machine that runs it):
   * its 0 is a price. An address elsewhere on the network is not taken for one.
   */
  local(id: string): boolean {
    const p = this.list.find((x) => x.id === id);
    if (!p) return false;
    try { return isLocalHost(new URL(p.baseUrl).hostname); } catch { return false; }
  }

  /**
   * Battuta's id of a provider an assistant calls by its own name (OpenCode's `moonshotai` is the
   * `kimi` preset): the first one set up with that name for it, or the name itself.
   */
  idFor(assistant: string, name: string): string {
    if (assistant !== 'opencode') return name;
    return this.list.find((p) => {
      const preset = PRESETS[p.preset];
      return preset?.opencode === name || (!!preset?.opencodePrefix && opencodeProviderName(p.id, preset.opencodePrefix) === name);
    })?.id ?? name;
  }

  private get(id: string): Provider {
    const p = this.list.find((x) => x.id === id);
    if (!p) throw new ProviderError('not-found');
    return p;
  }

  async add(input: z.infer<typeof AddProviderSchema>): Promise<ProviderView> {
    const preset = PRESETS[input.preset];
    if (!preset && input.preset !== CUSTOM) throw new ProviderError('bad-preset');
    if (preset && !preset.byHand && !this.servesOf(preset).length) throw new ProviderError('bad-preset');
    // A by-hand one serves only OpenCode, and only while it is on: with it off, there is nothing to add it for.
    if (preset?.byHand && this.d.opencode?.() !== true) throw new ProviderError('bad-preset');
    // A prepared provider once; a by-hand one as many times as wanted, each with its own name and address.
    const id = preset && !preset.byHand ? input.preset : slug(input.name ?? '');
    if (!PROVIDER_ID.test(id) || id === CLAUDE || id === CUSTOM || id === OPENAI_CUSTOM || ((!preset || preset.byHand) && PRESETS[id])) throw new ProviderError('bad-name');
    if (this.has(id)) throw new ProviderError('exists');
    const raw = preset && !preset.byHand ? preset.baseUrl : input.baseUrl;
    if (!raw) throw new ProviderError('bad-name');
    const address = preset?.byHand ? openAiAddress(raw) : { baseUrl: raw, addedV1: false };
    const baseUrl = address.baseUrl;
    checkAddress(baseUrl);
    const p: Provider = ProviderSchema.parse({ id, preset: preset ? input.preset : CUSTOM, name: preset && !preset.byHand ? preset.name : input.name, baseUrl, models: [] });
    // Before anything is stored: a refusal leaves no provider and no key behind.
    const listed = input.verify ? await this.listModels(p, input.key?.trim() || await this.key(p)) : null;
    // A public model list (OpenRouter's) answers any text: the preset's own key check says whether the key is good.
    if (input.verify && input.key?.trim() && preset?.keyCheck) {
      const h = await this.probe(p, input.key.trim());
      if (h.state === 'bad-key' || h.state === 'rejected') throw new ProviderError(h.state);
    }
    if (input.key) { p.keyHint = await this.storeKey(id, input.key); p.keyOrigin = originOf(baseUrl) ?? undefined; }
    else { const k = await this.key(p); if (k) p.keyHint = keyHint(k); }
    // Another add of the same one (a second tab, a second person) may have finished during the awaits
    // above: checked again with none between it and the push.
    if (this.has(id)) throw new ProviderError('exists');
    this.list.push(p);
    await this.save();
    if (listed) this.cache.set(id, { at: this.now(), models: listed });
    return address.addedV1 ? { ...this.view(p), addedV1: true } : this.view(p);
  }

  async edit(id: string, e: z.infer<typeof EditProviderSchema>): Promise<ProviderView> {
    const p = this.get(id);
    const byHand = PRESETS[p.preset]?.byHand;
    const address = e.baseUrl === undefined ? null : byHand ? openAiAddress(e.baseUrl) : { baseUrl: e.baseUrl, addedV1: false };
    const baseUrl = address?.baseUrl;
    if (baseUrl !== undefined) checkAddress(baseUrl);
    const beforeOrigin = p.keyOrigin ?? originOf(p.baseUrl);
    const moved = baseUrl !== undefined && originOf(baseUrl) !== beforeOrigin;
    // A key saved or set by a variable belongs to its origin. Another origin never gets it: a saved
    // one is deleted here; one from a variable cannot be, so the address stays as it is.
    if (moved && !e.key && p.keyHint) {
      if (this.d.secrets.variableHint?.(secretName(id))) throw new ProviderError('key-origin');
      try {
        await this.d.secrets.delete(secretName(id));
      } catch (err) {
        throw new ProviderError(err instanceof SecretError && err.code === 'locked' ? 'secrets-locked' : 'secrets');
      }
      delete p.keyHint;
      delete p.keyOrigin;
    }
    if (e.name !== undefined && (p.preset === CUSTOM || byHand)) p.name = e.name;
    if (baseUrl !== undefined) p.baseUrl = baseUrl;
    if (e.fastModel !== undefined) { if (e.fastModel === null) delete p.fastModel; else p.fastModel = e.fastModel; }
    if (e.models !== undefined) p.models = [...new Set(e.models)];
    if (e.key) { p.keyHint = await this.storeKey(id, e.key); p.keyOrigin = originOf(p.baseUrl) ?? undefined; }
    else if (p.keyHint && !p.keyOrigin) p.keyOrigin = originOf(p.baseUrl) ?? undefined;
    this.cache.delete(id);
    // Another address or key: the last check said nothing about this one.
    if (e.baseUrl !== undefined || e.key) this.forget(id);
    await this.save();
    return address?.addedV1 ? { ...this.view(p), addedV1: true } : this.view(p);
  }

  async remove(id: string): Promise<void> {
    this.get(id);
    // A locked keychain keeps the provider: removing it would leave its key behind unseen.
    await this.d.secrets.delete(secretName(id)).catch((e: unknown) => { if (e instanceof SecretError && e.code === 'locked') throw new ProviderError('secrets-locked'); });
    this.list = this.list.filter((p) => p.id !== id);
    this.cache.delete(id);
    this.forget(id);
    await this.save();
  }

  private async storeKey(id: string, key: string): Promise<string> {
    const k = key.trim();
    // Its variable wins over anything saved: a key typed here would never be used.
    if (this.d.secrets.variableHint?.(secretName(id))) throw new ProviderError('key-from-variable');
    try {
      await this.d.secrets.set(secretName(id), k);
    } catch (e) {
      // The variables-only store (BATTUTA_SECRETS=env): it reads keys, never saves one. A locked
      // keychain (Linux): unlock it and try again.
      const code = e instanceof SecretError ? e.code : null;
      throw new ProviderError(code === 'read-only' ? 'secrets-env-only' : code === 'locked' ? 'secrets-locked' : 'secrets');
    }
    return keyHint(k);
  }

  private async key(p: Provider): Promise<string | null> {
    return this.d.secrets.get(secretName(p.id)).catch(() => null);
  }

  /**
   * `anthropic`: the call speaks the Claude API (its headers). OpenRouter answers its own model list
   * in another shape when it sees them (paged, ids changed: seen 3 Nov 2026), so lists go without.
   */
  private async call(url: string, key: string | null, init: { method?: string; body?: unknown; anthropic?: boolean; keyHeader?: string; timeoutMs?: number; signal?: AbortSignal; preset?: Preset; session?: boolean } = {}): Promise<unknown> {
    const f = this.d.fetch ?? (globalThis.fetch as unknown as Fetch);
    const claudeApi = init.anthropic ?? true;
    const headers: Record<string, string> = {
      accept: 'application/json',
      ...(init.preset?.identify ? { 'user-agent': this.userAgent() } : {}),
      ...(init.session && init.preset?.sessionHeader ? { [init.preset.sessionHeader]: `ses_${randomUUID().replace(/-/g, '')}` } : {}),
      ...(claudeApi ? { 'anthropic-version': '2023-06-01' } : {}),
    };
    if (key && init.keyHeader) headers[init.keyHeader] = key;
    else if (key) { headers.authorization = `Bearer ${key}`; if (claudeApi) headers['x-api-key'] = key; }
    if (init.body !== undefined) headers['content-type'] = 'application/json';
    let r;
    try {
      const limit = AbortSignal.timeout(init.timeoutMs ?? TIMEOUT_MS);
      r = await f(url, { method: init.method ?? 'GET', headers, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}), signal: init.signal ? AbortSignal.any([limit, init.signal]) : limit, redirect: 'manual' });
    } catch (e) {
      if (init.signal?.aborted) throw new ProviderError('unreachable');
      if (networkReason(e) === 'timeout') throw new ProviderError('timeout');
      throw new ProviderError('unreachable');
    }
    // A redirect is not followed: it would carry the key to wherever it points.
    if (r.status === 0 || (r.status >= 300 && r.status < 400)) throw new ProviderError('redirect');
    if (!r.ok) {
      const detail = await providerDetail(r, key);
      throw new ProviderError(r.status === 401 || r.status === 403 ? 'no-key' : 'rejected', detail);
    }
    return r.json();
  }

  /**
   * The provider's models with the effort levels each one accepts (spec 6): Ollama says it per
   * model in /api/show, OpenRouter in its model list; for the rest, every level, marked as unknown.
   * Models typed by hand come first. Kept for ten minutes.
   */
  /** The last list read for that provider, without asking it: what a loose model name may use. */
  cachedModels(id: string): ProviderModel[] | null {
    const hit = this.cache.get(id);
    return hit && this.now() - hit.at < CACHE_MS ? hit.models : null;
  }

  async models(id: string, fresh = false): Promise<ProviderModel[]> {
    const p = this.get(id);
    const hit = this.cache.get(id);
    if (hit && !fresh && this.now() - hit.at < CACHE_MS) return hit.models;
    let listed: ProviderModel[] = [];
    try {
      listed = await this.listModels(p, await this.key(p));
    } catch (e) {
      if (!p.models.length) throw e;
    }
    const manual = p.models.filter((m) => !listed.some((x) => x.id === m)).map((m) => ({ id: m, name: m, efforts: [...EFFORTS], effortsKnown: false }));
    const models = [...manual, ...listed];
    this.cache.set(id, { at: this.now(), models });
    return models;
  }

  /** What the provider itself lists, in its catalogue's shape; its errors as they come. */
  private listModels(p: Provider, key: string | null): Promise<ProviderModel[]> {
    const preset = PRESETS[p.preset];
    const catalog = preset?.catalog ?? 'generic';
    const call = (url: string, k: string | null, init: { method?: string; body?: unknown; anthropic?: boolean; keyHeader?: string }) => this.call(url, k, { ...init, ...(preset ? { preset } : {}) });
    const modelsPath = preset?.modelsPath ?? '/v1/models';
    return catalogModels(catalog, p, key, call, { efforts: EFFORTS, onScale }, `${p.baseUrl}${modelsPath}`);
  }

  /**
   * Estado's check of one provider: that its address answers and, where a free call says so, that
   * its key is good. Never a call that spends tokens, never a redirect followed, and the key only
   * to the provider's own origin. Kept five minutes unless `force`; two at once share one call.
   */
  async check(id: string, opts: { force?: boolean } = {}): Promise<ProviderHealth> {
    const p = this.get(id);
    const last = this.health.get(id);
    if (last && !opts.force && this.now() - last.at < HEALTH_MS) return last;
    const gen = this.gens.get(id) ?? 0;
    const busy = this.checking.get(id);
    if (busy && busy.gen === gen) return busy.run;
    const run = this.probe(p).then(({ verified, ...h }) => {
      const prev = this.health.get(id);
      // No answer counts as a warning the second time in a row, a minute apart at least: once may be a blip.
      const fails = h.state !== 'unreachable' ? 0
        : prev?.state === 'unreachable' ? prev.fails + (this.now() - prev.at >= FAIL_GAP_MS ? 1 : 0) : 1;
      // A 403 on a call that does not check the key (a model list) says nothing sure about the key.
      const counts = h.state === 'bad-key' || (h.state === 'rejected' && verified) || (h.state === 'unreachable' && fails >= 2);
      const next = { ...h, at: this.now(), fails, counts };
      // The address or key changed meanwhile: this answer was for the old one.
      if (this.has(id) && (this.gens.get(id) ?? 0) === gen) this.health.set(id, next);
      return next;
    }).finally(() => { if (this.checking.get(id)?.run === run) this.checking.delete(id); });
    this.checking.set(id, { gen, run });
    return run;
  }

  private forget(id: string): void {
    this.health.delete(id);
    this.gens.set(id, (this.gens.get(id) ?? 0) + 1);
  }

  /**
   * Every provider (or those `only` names), at once. When none of the remote ones got any answer
   * and the machine has no network, or two or more had no route at all, it is the network, not the
   * providers: they say so and do not count (their count of failures stays as it was).
   */
  async checkAll(opts: { force?: boolean; only?: (id: string) => boolean } = {}): Promise<void> {
    if (this.round && !opts.force && !opts.only) return this.round;
    const ids = this.list.map((p) => p.id).filter((id) => !opts.only || opts.only(id));
    const run = (async () => {
      const before = new Map(ids.map((id) => [id, this.health.get(id)?.at]));
      await Promise.all(ids.map((id) => this.check(id, opts).catch(() => null)));
      const fresh = ids.filter((id) => this.health.get(id)?.at !== before.get(id) || opts.force);
      const remote = fresh.filter((id) => { const p = this.list.find((x) => x.id === id); return !!p && !isLocalHost(new URL(p.baseUrl).hostname); });
      const hs = remote.map((id) => this.health.get(id)).filter((h): h is NonNullable<typeof h> => !!h && h.state !== 'no-key');
      const silent = hs.length > 0 && hs.every((h) => h.state === 'unreachable' && h.status === undefined);
      const offline = silent && (this.d.online?.() === false || hs.filter((h) => h.noRoute).length >= 2);
      if (offline) for (const h of hs) { h.reason = 'offline'; h.counts = false; }
    })();
    if (!opts.force && !opts.only) this.round = run.finally(() => { this.round = null; });
    return run;
  }

  /** `candidate`: a key not stored yet, tried before it is (`add` with `verify`). */
  private async probe(p: Provider, candidate?: string): Promise<Omit<ProviderHealth, 'at' | 'fails' | 'counts'> & { noRoute?: boolean; verified?: boolean }> {
    const preset = PRESETS[p.preset];
    const needsKey = preset ? preset.needsKey : true;
    const key = candidate ?? await this.key(p);
    if (needsKey && !key) return { state: 'no-key', reason: 'no-key' };
    const catalog = preset?.catalog ?? 'generic';
    const base = new URL(p.baseUrl);
    // The key check belongs to the preset's own address: one edited to a proxy goes by its model list.
    const keyCheck = preset?.keyCheck && p.baseUrl === preset.baseUrl ? preset.keyCheck : undefined;
    const modelsPath = preset?.modelsPath ?? '/v1/models';
    const url = keyCheck ? new URL(keyCheck, base).href : catalog === 'ollama' ? `${p.baseUrl}/api/tags` : `${p.baseUrl}${modelsPath}`;
    // Never anywhere but the provider's own origin.
    if (new URL(url).origin !== base.origin) return { state: 'unreachable', reason: 'network' };
    const verifies = !!keyCheck || !needsKey;
    const claudeApi = !keyCheck && catalog === 'generic';
    const headers: Record<string, string> = { accept: 'application/json', ...(preset?.identify ? { 'user-agent': this.userAgent() } : {}), ...(claudeApi ? { 'anthropic-version': '2023-06-01' } : {}) };
    // Gemini takes the key in its own header; every other one as a bearer.
    if (key && catalog === 'google') headers['x-goog-api-key'] = key;
    else if (key) { headers.authorization = `Bearer ${key}`; if (claudeApi) headers['x-api-key'] = key; }
    const f = this.d.fetch ?? (globalThis.fetch as unknown as Fetch);
    let status: number;
    try {
      status = (await f(url, { method: 'GET', headers, signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS), redirect: 'manual' })).status;
    } catch (e) {
      return { state: 'unreachable', reason: networkReason(e), ...(noNetwork(e) ? { noRoute: true } : {}) };
    }
    if (status === 0 || (status >= 300 && status < 400)) return { state: 'unreachable', reason: 'redirect', status };
    // 429: too many calls, so the key was taken.
    if ((status >= 200 && status < 300) || status === 429) return { state: verifies ? 'ok' : 'reachable', reason: verifies ? 'key' : 'listed', status };
    // Gemini answers a key that is not valid with 400 (its API's errors). The OpenAI-compatible one
    // may need a key it was not given: that is said as missing, not as a key that is wrong.
    if (status === 401 || (status === 400 && catalog === 'google')) return { state: status === 401 && !key && preset?.keyOptional ? 'no-key' : 'bad-key', reason: 'http', status };
    if (status === 403) return { state: 'rejected', reason: 'http', status, verified: verifies };
    if (status >= 500) return { state: 'unreachable', reason: 'http', status };
    // Another answer (404, 405…): the address is there; the key is tried when a session uses it.
    return { state: 'reachable', reason: 'listed', status };
  }

  /**
   * «Probar», the same for every provider; inside, what is checked: a provider that speaks the
   * Claude API, the smallest real call with this model (or the first one); one only OpenCode reaches,
   * its free key check (`probe`: the saved key, only to its own origin, no redirect followed, no
   * inference). One at a time per provider: a click while one runs gets that one's answer.
   */
  test(id: string, model?: string): Promise<TestResult> {
    const running = this.testing.get(id);
    if (running) return running;
    const run = this.testOnce(id, model).finally(() => { if (this.testing.get(id) === run) this.testing.delete(id); });
    this.testing.set(id, run);
    return run;
  }

  private async testOnce(id: string, model?: string): Promise<TestResult> {
    const p = this.get(id);
    if (!this.servesClaude(p)) {
      // Its health check, run now: what Estado and the card show is brought up to date too.
      const h = await this.check(id, { force: true });
      if (h.state === 'ok') return { ok: true };
      if (h.state === 'reachable') return { ok: true, unverified: true };
      if (h.state === 'no-key') return { ok: false, error: 'no-key' };
      if (h.state === 'bad-key') return { ok: false, error: 'bad-key' };
      if (h.state === 'rejected') return { ok: false, error: 'rejected' };
      return { ok: false, error: h.reason === 'redirect' ? 'redirect' : 'unreachable' };
    }
    const key = await this.key(p);
    if (PRESETS[p.preset]?.needsKey !== false && !key) return { ok: false, error: 'no-key' };
    try {
      const m = model ?? p.fastModel ?? p.models[0] ?? (await this.models(id))[0]?.id;
      if (!m) return { ok: false, error: 'no-models' };
      await this.call(`${p.baseUrl}/v1/messages`, key ?? 'ollama', { method: 'POST', body: { model: m, max_tokens: 8, messages: [{ role: 'user', content: 'ping' }] }, preset: PRESETS[p.preset] });
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof ProviderError ? e.code : 'unreachable' };
    }
  }

  /**
   * One short answer from a provider with a key (or a local model): the shape its preset declares.
   * No tools and no memory: one system message and one user message. The answer has tokens; a price
   * only when the provider gives one (and 0 for a flat rate or a local model).
   */
  async complete(id: string, model: string, o: { system?: string; user: string; maxTokens: number; timeoutMs?: number; signal?: AbortSignal }): Promise<ProviderAnswer> {
    const p = this.get(id);
    const preset = PRESETS[p.preset];
    const api = this.apiOf(id);
    if (!api) throw new ProviderError('unsupported');
    const key = await this.key(p);
    if ((preset?.needsKey ?? true) && !key) throw new ProviderError('no-key');
    const url = api === 'messages' ? `${p.baseUrl}/v1/messages` : `${p.baseUrl}${preset?.chatPath ?? '/v1/chat/completions'}`;
    const body = api === 'messages'
      ? { model, max_tokens: o.maxTokens, temperature: 0, ...(o.system ? { system: o.system } : {}), messages: [{ role: 'user', content: o.user }] }
      : { model, max_tokens: o.maxTokens, temperature: 0, messages: [...(o.system ? [{ role: 'system', content: o.system }] : []), { role: 'user', content: o.user }] };
    const json = await this.call(url, key, { method: 'POST', body, anthropic: api === 'messages', ...(preset ? { preset, session: true } : {}), ...(o.timeoutMs !== undefined ? { timeoutMs: o.timeoutMs } : {}), ...(o.signal ? { signal: o.signal } : {}) }) as Record<string, unknown>;
    let text = '';
    let input = 0;
    let output = 0;
    let cacheRead = 0;
    let cacheCreation = 0;
    let priced: number | null = null;
    let reported = false;
    if (api === 'messages') {
      const content = json.content;
      if (Array.isArray(content)) for (const part of content) {
        if (part && typeof part === 'object' && (part as { type?: unknown }).type === 'text') text += String((part as { text?: unknown }).text ?? '');
      } else if (typeof content === 'string') text = content;
      const u = json.usage as Record<string, unknown> | undefined;
      reported = !!u && ['input_tokens', 'output_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens'].some((k) => typeof u[k] === 'number');
      input = Number(u?.input_tokens ?? 0); output = Number(u?.output_tokens ?? 0);
      cacheRead = Number(u?.cache_read_input_tokens ?? 0); cacheCreation = Number(u?.cache_creation_input_tokens ?? 0);
    } else {
      const choices = json.choices;
      const first = Array.isArray(choices) ? choices[0] as { message?: { content?: unknown } } | undefined : undefined;
      const content = first?.message?.content;
      if (typeof content === 'string') text = content;
      else if (Array.isArray(content)) for (const part of content) if (part && typeof part === 'object' && typeof (part as { text?: unknown }).text === 'string') text += (part as { text: string }).text;
      const u = json.usage as Record<string, unknown> | undefined;
      reported = !!u && ['prompt_tokens', 'completion_tokens', 'total_tokens'].some((k) => typeof u[k] === 'number');
      input = Number(u?.prompt_tokens ?? 0); output = Number(u?.completion_tokens ?? 0);
      if (typeof u?.cost === 'number' && Number.isFinite(u.cost)) priced = u.cost;
    }
    const local = this.local(id);
    const flat = this.flatRate(id);
    const costUsd = local || flat ? 0 : priced;
    const costSource: CostSource = local || flat ? 'plan' : priced !== null ? 'provider' : 'none';
    const tok = (v: unknown): number => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0; };
    // No usage from the provider: an estimate, marked as such, so a budget still sees the spend.
    const usage: TurnUsage = reported
      ? { inputTokens: tok(input), outputTokens: tok(output), cacheReadTokens: tok(cacheRead), cacheCreationTokens: tok(cacheCreation) }
      : {
        inputTokens: Math.max(1, Math.ceil(((o.system?.length ?? 0) + o.user.length) / 4)), outputTokens: o.maxTokens,
        cacheReadTokens: 0, cacheCreationTokens: 0, estimated: true,
      };
    return { text: text.slice(0, 16_000), usage, costUsd, costSource };
  }

  /**
   * What a session of this provider gets (spec 6): its address, its key and its models for every
   * role Claude Code has (main, subagents, background). The account's own variables are cleared.
   */
  async launchEnv(id: string, model: string): Promise<Record<string, string>> {
    const p = this.get(id);
    if (!this.servesClaude(p)) throw new ProviderError('other-assistant');
    const key = await this.key(p);
    if (PRESETS[p.preset]?.needsKey !== false && !key) throw new ProviderError('no-key');
    return {
      ANTHROPIC_BASE_URL: p.baseUrl,
      // Ollama on this machine wants some token and ignores it (its documentation).
      ANTHROPIC_AUTH_TOKEN: key ?? 'ollama',
      ANTHROPIC_API_KEY: '',
      ANTHROPIC_MODEL: model,
      ANTHROPIC_DEFAULT_OPUS_MODEL: model,
      ANTHROPIC_DEFAULT_SONNET_MODEL: model,
      ANTHROPIC_DEFAULT_HAIKU_MODEL: p.fastModel ?? model,
      CLAUDE_CODE_SUBAGENT_MODEL: model,
    };
  }

  /** Whether this configured provider serves that assistant here (OpenCode only while it is tried). */
  serves(id: string, assistant: AssistantId): boolean {
    const p = this.list.find((x) => x.id === id);
    if (!p) return false;
    return assistant === 'claude-code' ? this.servesClaude(p) : this.servesOf(PRESETS[p.preset]).includes(assistant);
  }

  /** «Otro» (a gateway that speaks the Claude API) and Claude Code's presets. */
  servesClaude(p: Provider | string): boolean {
    const provider = typeof p === 'string' ? this.list.find((x) => x.id === p) : p;
    if (!provider) return false;
    const preset = PRESETS[provider.preset];
    return !preset || preset.assistants.includes('claude-code');
  }

  /**
   * What an OpenCode session of this provider gets: its key, in OpenCode's own configuration
   * (`OPENCODE_CONFIG_CONTENT`), under OpenCode's name for it, and that provider the only one on, so no
   * other key or provider the machine has reaches the session. OpenCode reaches it at its own address.
   */
  async opencodeLaunch(id: string, model?: string): Promise<OpencodeProviderConfig> {
    const p = this.get(id);
    const preset = PRESETS[p.preset];
    if (preset?.opencodePrefix) {
      if (this.d.opencode?.() !== true) throw new ProviderError('other-assistant');
      // The list read at launch may be gone after a restart: the chosen model goes in too, so a new
      // session after a restart gets it again.
      const models = [...new Set([...p.models, ...(this.cachedModels(id)?.map((m) => m.id) ?? []), ...(model ? [model] : [])])];
      return openAiOpencodeConfig({ id: p.id, name: p.name, baseUrl: p.baseUrl, models }, await this.key(p), preset.opencodePrefix);
    }
    const name = preset?.opencode;
    if (!name || !preset.assistants.includes('opencode')) throw new ProviderError('other-assistant');
    // Edited to another address (a company gateway): its key is that gateway's, and OpenCode would
    // send it to the provider's own address. Not used.
    if (p.baseUrl !== preset.baseUrl) throw new ProviderError('other-address');
    const key = await this.key(p);
    if (!key) throw new ProviderError('no-key');
    return { provider: name, config: { provider: { [name]: { options: { apiKey: key } } }, enabled_providers: [name] } };
  }
}
