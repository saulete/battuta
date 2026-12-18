/**
 * Development probe: one cheap turn per provider, to see how its API reports reasoning tokens.
 *
 *   node scripts/probe-reasoning.ts <provider> <model> [--shape anthropic|openai] [--base-url url] [--out file]
 *
 * The key comes from Battuta's secret store (`provider.<id>`), in `BATTUTA_HOME` or `~/.battuta`, and is
 * never printed. It is a direct API call: it touches no session and no project; only the raw `usage`
 * object goes out. No credentials, no conversation text.
 */
import { writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createSecrets } from '../src/system/secrets.ts';

const PRESETS: Record<string, string> = {
  openrouter: 'https://openrouter.ai/api',
  kimi: 'https://api.moonshot.ai/anthropic',
  zai: 'https://api.z.ai/api/anthropic',
  deepseek: 'https://api.deepseek.com/anthropic',
};
const arg = (k: string) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
const positional = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && !(i > 0 && all[i - 1]?.startsWith('--')));
const [provider, model] = positional;
if (!provider || !model) throw new Error('usage: node scripts/probe-reasoning.ts <provider> <model> [--shape anthropic|openai] [--base-url url] [--out file]');
const shape = arg('--shape') === 'openai' ? 'openai' : 'anthropic';
const base = (arg('--base-url') ?? PRESETS[provider] ?? '').replace(/\/$/, '');
if (!base) throw new Error(`unknown provider: ${provider} (pass --base-url)`);

const home = process.env.BATTUTA_HOME ? resolve(process.env.BATTUTA_HOME) : join(homedir(), '.battuta');
const secrets = createSecrets({ home, env: process.env });
const key = await secrets.get(`provider.${provider}`).catch(() => null);
let out: Record<string, unknown>;
if (!key) {
  out = { provider, model, shape, error: 'no-key' };
} else {
  const url = `${base}/v1/${shape === 'anthropic' ? 'messages' : 'chat/completions'}`;
  const prompt = 'What is 17*23? Think it through, then reply with just the number.';
  const headers: Record<string, string> = shape === 'anthropic'
    ? { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', authorization: `Bearer ${key}`, 'x-api-key': key }
    : { 'content-type': 'application/json', authorization: `Bearer ${key}` };
  const body: Record<string, unknown> = shape === 'anthropic'
    ? { model, max_tokens: 2048, messages: [{ role: 'user', content: prompt }], thinking: { type: 'enabled', budget_tokens: 1024 } }
    : { model, max_completion_tokens: 2048, messages: [{ role: 'user', content: prompt }], reasoning: { effort: 'low' } };
  const call = async (b: Record<string, unknown>) => {
    const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(b) });
    const text = await res.text();
    let json: Record<string, unknown> | null = null;
    try { json = JSON.parse(text) as Record<string, unknown>; } catch { /* not json */ }
    return { status: res.status, json, text };
  };
  let r = await call(body);
  // Some Anthropic-compatible providers do not take `thinking`; what matters is their usage shape.
  if (r.status === 400 && shape === 'anthropic') {
    const rest = { ...body };
    delete rest.thinking;
    r = await call(rest);
  }
  out = { provider, model, shape, status: r.status, usage: r.json?.usage ?? null, ...(r.json?.usage ? {} : { error: r.text.slice(0, 400) }) };
}
console.log(JSON.stringify(out, null, 2));
const file = arg('--out');
if (file) await writeFile(file, JSON.stringify(out, null, 2));
