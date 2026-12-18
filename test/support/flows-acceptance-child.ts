import { join } from 'node:path';
import pg from 'pg';
import { createApp } from '../../src/wiring.ts';
import { FakeEngine } from '../../src/engine/fake.ts';
import { PYTHON_RELEASE, pythonPlatform } from '../../src/system/python/index.ts';
import type { Fetch } from '../../src/core/providers/index.ts';
import type { Secrets } from '../../src/system/secrets.ts';
import { noteFromFacts, readInvoice } from './facturas-model.ts';
import { PostgresTestStore } from './postgres-data-store.ts';
import { cachedPythonPackage } from './python.ts';
import type { StoreAddress } from './flows-state.ts';

/**
 * The Battuta of the invoices' acceptance test (plan of Flujos, §5): a whole app in a process of its
 * own, so the test can kill it with SIGKILL and start it again over the same data. Nothing of the
 * flow is played: the routine runs its stored copy with Battuta's own Python under this computer's
 * enclosure, and its AI steps go through the short question to a provider. Only two things are fake:
 * the assistants' engine and the provider's network, a local stand-in that answers from the text
 * Battuta's reader took from each PDF (`readInvoice`) and writes the note from the facts it is given.
 *
 * argv: { dir, home, store } as JSON; `store` null is the SQLite of the data folder, a Postgres
 * address the common battery's engine. It prints `READY {port, token}` and closes on SIGTERM.
 */

const { dir, home, store } = JSON.parse(process.argv[2]!) as { dir: string; home: string; store: StoreAddress | null };

/** The provider's key lives in memory: set on every start, as a keychain would keep it. */
const saved = new Map<string, string>([['provider.openrouter', 'sk-fake-acceptance']]);
const secrets: Secrets = {
  kind: 'env',
  get: async (name) => saved.get(name) ?? null,
  set: async (name, value) => { saved.set(name, value); },
  delete: async (name) => { saved.delete(name); },
  check: async () => ({ ok: true }),
};

const answer = (body: unknown) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });

/** The provider: the item between the markers is the document's text (leer) or the facts (redactar). */
const provider: Fetch = async (url, init) => {
  if (!url.endsWith('/v1/messages')) return { ok: false, status: 404, json: async () => ({}), text: async () => 'not here' };
  const body = JSON.parse(String(init?.body ?? '{}')) as { system?: string; messages: { role: string; content: string }[] };
  const system = body.system ?? '';
  const user = body.messages.find((m) => m.role === 'user')?.content ?? '';
  const block = /<external-content-[^>]+>\n([\s\S]*?)\n<\/external-content-/.exec(user)?.[1] ?? '[]';
  const text = ((JSON.parse(block) as { text: string }[])[0]?.text) ?? '';
  let content: string;
  if (system.includes('JSON Schema')) {
    content = JSON.stringify(readInvoice(text.replace(/^\[page \d+\]\n/gm, '')));
  } else {
    const facts = (() => { try { return JSON.parse(text) as unknown; } catch { return text; } })();
    content = noteFromFacts(facts);
  }
  return answer({ content: [{ type: 'text', text: content }], usage: { input_tokens: 900, output_tokens: 100 } });
};

const testDataStore = store?.kind === 'postgres'
  ? (() => { const pool = new pg.Pool({ connectionString: store.url, max: 4 }); return () => new PostgresTestStore(pool, store.schema); })()
  : undefined;

const app = await createApp({
  env: {
    HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH,
    BATTUTA_SECRETS: 'env', LANG: 'es_ES.UTF-8',
  },
  port: 0, webRoot: dir, engine: new FakeEngine(), secrets, fetch: provider,
  pythonDownload: { release: PYTHON_RELEASE, platform: pythonPlatform(), fetch: cachedPythonPackage },
  // The invoices were copied in just now: taken at once, as files of an hour ago would be.
  flowTest: { recentMs: 0 },
  ...(testDataStore ? { testDataStore } : {}),
});

process.on('SIGTERM', () => { void app.close().then(() => process.exit(0), () => process.exit(1)); });
process.stdout.write(`READY ${JSON.stringify({ port: app.port, token: app.token })}\n`);
