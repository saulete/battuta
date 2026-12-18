import type { AssistantId } from '../../shared/assistants.ts';
import type { Catalog } from './catalogs.ts';

/**
 * The providers that come ready to add (spec 6): each one's address, what it needs, the shape of its
 * model list and of its completion API, and whom it serves. `custom` is Battuta's own name for a
 * gateway the person adds by hand; its record has no preset. «Otro compatible con OpenAI» is a
 * preset of a special kind (`byHand`): it is not offered, and is added many times under a name.
 */
/**
 * `keyCheck`: a free call on the provider's own origin that refuses a wrong key (its public API
 * documentation), for Estado. Without one, Estado reads the model list and says only that it answers.
 * `assistants`: whom it serves (Claude Code's speak the Claude API at `baseUrl`); `opencode`: its name
 * in OpenCode, which reaches it at its own address with the same key.
 */
export interface Preset {
  name: string; baseUrl: string; needsKey: boolean; flatRate: boolean; catalog: Catalog; keyUrl: string | null; keyCheck?: string;
  assistants: readonly AssistantId[]; opencode?: string;
  /** Added by hand, many times, each with an id made from its name: not offered as a preset. */
  byHand?: true;
  /** Its key may be left empty (a service on this machine). */
  keyOptional?: true;
  /** The path of its model list under `baseUrl`; absent: `/v1/models`. */
  modelsPath?: string;
  /** Its name in OpenCode is this prefix and Battuta's id, not a fixed name. */
  opencodePrefix?: string;
  /** The shape of its completion API in this cut; absent: not supported. */
  api?: 'messages' | 'chat';
  /** The path of Chat Completions under `baseUrl`; absent: `/v1/chat/completions`. */
  chatPath?: string;
  /** A gateway that wants a stable id per conversation in this header (`ses_…`). */
  sessionHeader?: string;
  /** A gateway that asks clients to identify themselves: Battuta's own user agent goes with its calls. */
  identify?: boolean;
}

const BOTH = ['claude-code', 'opencode'] as const;
const OPENCODE_ONLY = ['opencode'] as const;

/** «Otro compatible con OpenAI»: added by hand, only for OpenCode, under the person's name. */
export const OPENAI_CUSTOM = 'custom-openai';

export const PRESETS: Record<string, Preset> = {
  ollama: { name: 'Ollama', baseUrl: 'http://localhost:11434', needsKey: false, flatRate: true, catalog: 'ollama', keyUrl: null, assistants: ['claude-code'], api: 'messages' },
  'ollama-cloud': { name: 'Ollama Cloud', baseUrl: 'https://ollama.com', needsKey: true, flatRate: true, catalog: 'ollama', keyUrl: 'https://ollama.com/settings/keys', assistants: BOTH, opencode: 'ollama-cloud', api: 'messages' },
  openrouter: { name: 'OpenRouter', baseUrl: 'https://openrouter.ai/api', needsKey: true, flatRate: false, catalog: 'openrouter', keyUrl: 'https://openrouter.ai/settings/keys', keyCheck: '/api/v1/key', assistants: BOTH, opencode: 'openrouter', api: 'messages' },
  deepseek: { name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/anthropic', needsKey: true, flatRate: false, catalog: 'generic', keyUrl: 'https://platform.deepseek.com/api_keys', keyCheck: '/models', assistants: BOTH, opencode: 'deepseek', api: 'messages' },
  kimi: { name: 'Kimi', baseUrl: 'https://api.moonshot.ai/anthropic', needsKey: true, flatRate: false, catalog: 'generic', keyUrl: 'https://platform.moonshot.ai/console/api-keys', keyCheck: '/v1/models', assistants: BOTH, opencode: 'moonshotai', api: 'messages' },
  zai: { name: 'Z.ai', baseUrl: 'https://api.z.ai/api/anthropic', needsKey: true, flatRate: false, catalog: 'generic', keyUrl: 'https://z.ai/manage-apikey/apikey-list', assistants: BOTH, opencode: 'zai', api: 'messages' },
  // OpenCode's only: they do not speak the Claude API.
  // Its own subscription: the key is the one OpenCode Console gives for Go, and OpenCode knows it as
  // `opencode-go` (checked against 2.3.0, whose models.dev entry takes `OPENCODE_API_KEY`).
  'opencode-go': { name: 'OpenCode Go', baseUrl: 'https://opencode.ai/inference/go', needsKey: true, flatRate: true, catalog: 'openai', keyUrl: 'https://opencode.ai/console/go', keyCheck: '/inference/go/v1/models', assistants: OPENCODE_ONLY, opencode: 'opencode-go', api: 'chat', chatPath: '/openai/v1/chat/completions', sessionHeader: 'x-opencode-session', identify: true },
  openai: { name: 'OpenAI', baseUrl: 'https://api.openai.com', needsKey: true, flatRate: false, catalog: 'openai', keyUrl: 'https://platform.openai.com/api-keys', keyCheck: '/v1/models', assistants: OPENCODE_ONLY, opencode: 'openai', api: 'chat' },
  google: { name: 'Google Gemini', baseUrl: 'https://generativelanguage.googleapis.com', needsKey: true, flatRate: false, catalog: 'google', keyUrl: 'https://aistudio.google.com/apikey', keyCheck: '/v1beta/models', assistants: OPENCODE_ONLY, opencode: 'google' },
  groq: { name: 'Groq', baseUrl: 'https://api.groq.com/openai', needsKey: true, flatRate: false, catalog: 'openai', keyUrl: 'https://console.groq.com/keys', keyCheck: '/openai/v1/models', assistants: OPENCODE_ONLY, opencode: 'groq', api: 'chat' },
  mistral: { name: 'Mistral', baseUrl: 'https://api.mistral.ai', needsKey: true, flatRate: false, catalog: 'openai', keyUrl: 'https://console.mistral.ai/api-keys', keyCheck: '/v1/models', assistants: OPENCODE_ONLY, opencode: 'mistral', api: 'chat' },
  xai: { name: 'xAI', baseUrl: 'https://api.x.ai', needsKey: true, flatRate: false, catalog: 'openai', keyUrl: 'https://console.x.ai', keyCheck: '/v1/models', assistants: OPENCODE_ONLY, opencode: 'xai', api: 'chat' },
};
PRESETS[OPENAI_CUSTOM] = {
  name: '', baseUrl: '', needsKey: false, flatRate: false, catalog: 'openai', keyUrl: null,
  assistants: OPENCODE_ONLY, byHand: true, keyOptional: true, modelsPath: '/models',
  opencodePrefix: 'battuta-', api: 'chat', chatPath: '/chat/completions',
};
export const CUSTOM = 'custom';
