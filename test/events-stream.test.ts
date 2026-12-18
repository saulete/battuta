import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { tempDir } from './helpers.ts';

async function startApp() {
  const { dir, cleanup } = await tempDir();
  const webRoot = join(dir, 'dist');
  await mkdir(webRoot);
  await writeFile(join(webRoot, 'app.js'), 'console.log(1)');
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  return { app, base, session, async close() { await app.close(); await cleanup(); } };
}

/** Reads an event stream until `until` shows up. */
async function readEvents(url: string, session: string, until: string): Promise<string> {
  const ac = new AbortController();
  const res = await fetch(url, { headers: { 'x-battuta-session': session }, signal: ac.signal });
  const reader = res.body!.getReader();
  let text = '';
  const timer = setTimeout(() => ac.abort(), 5000);
  try {
    while (!text.includes(until)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
  } catch { /* aborted: checked below */ } finally { clearTimeout(timer); ac.abort(); }
  assert.ok(text.includes(until), `stream ended without ${until}`);
  return text;
}

const delta = (text: string) => ({ sessionId: 's1', event: { type: 'text-delta', messageId: 'm1', text } });

test('over HTTP: a tab that reconnects after a long answer catches up with what it needs, without reset', async () => {
  const s = await startApp();
  try {
    const hub = s.app.hub;
    const seen = hub.publish('ui', { n: 1 });
    // More deltas than the whole buffer holds (5 000).
    for (let i = 0; i < 6000; i++) hub.publish('chat', delta(`w${i} `));
    hub.publish('chat', { sessionId: 's1', event: { type: 'assistant', messageId: 'm1', blocks: [{ kind: 'text', text: 'all of it' }] } });
    hub.publish('ui', { n: 2 });
    const caught = await readEvents(`${s.base}/api/events?boot=${hub.bootId}&last=${seen}`, s.session, 'event: hello');
    assert.doesNotMatch(caught, /event: reset/);
    assert.doesNotMatch(caught, /text-delta/, 'the deltas are not replayed');
    assert.match(caught, /all of it/);
    assert.match(caught, /"n":2/);
  } finally { await s.close(); }
});

test('over HTTP: a tab that stops reading is not buffered without limit; when it reads again it gets reset, then live events', async () => {
  const s = await startApp();
  try {
    const sock = connect(s.app.port, '127.0.0.1');
    await new Promise<void>((r) => sock.once('connect', () => r()));
    sock.write(`GET /api/events HTTP/1.1\r\nHost: 127.0.0.1:${s.app.port}\r\nx-battuta-session: ${s.session}\r\n\r\n`);
    let received = 0;
    let text = '';
    const take = (b: Buffer) => { received += b.length; text = (text + b.toString('latin1')).slice(-200_000); };
    sock.on('data', take);
    await new Promise<void>((r) => { const check = () => (text.includes('event: hello') ? r() : setTimeout(check, 10)); check(); });
    sock.pause();
    // 40 MB of events while the tab reads nothing.
    const chunk = 'x'.repeat(64 * 1024);
    for (let i = 0; i < 640; i++) s.app.hub.publish('ui', { i, chunk });
    await new Promise((r) => setTimeout(r, 100));
    sock.resume();
    await new Promise<void>((r, j) => {
      const t = setTimeout(() => j(new Error('no reset')), 10_000);
      const check = () => (text.includes('event: reset') ? (clearTimeout(t), r()) : setTimeout(check, 10));
      check();
    });
    assert.ok(received < 20 * 1024 * 1024, `the tab got ${(received / 1024 / 1024).toFixed(1)} MB of 40: the rest was never queued`);
    s.app.hub.publish('ui', { after: 'reset' });
    await new Promise<void>((r) => { const check = () => (text.includes('"after":"reset"') ? r() : setTimeout(check, 10)); check(); });
    sock.destroy();
  } finally { await s.close(); }
});
