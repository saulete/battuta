import { test } from 'node:test';
import type { IncomingMessage } from 'node:http';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { localSignInEnabled } from '../src/server/local-sign-in.ts';
import type { DialogAnswer } from '../src/system/confirm-dialog.ts';
import type { PeerOwner } from '../src/system/peer-owner.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Entrar en este equipo» through the API (spec 4). Only Battuta's own page on this machine, in
 * the account Battuta runs as, opens the system's question, and only its «Permitir» gives a session.
 * What is refused before the question (another origin, another account, another machine) neither
 * takes the turn nor counts against the limit. The request's id is a secret: one session, once.
 */
async function start(over: { env?: Record<string, string>; owner?: PeerOwner; dialog?: boolean } = {}) {
  const { dir, cleanup } = await tempDir();
  const asked: { digits: string; answer: (a: DialogAnswer) => void }[] = [];
  let owner: PeerOwner = over.owner ?? 'same';
  // A lookup the test holds open (lsof or PowerShell taking their time).
  let hold: Promise<void> | null = null;
  let looking = 0;
  let lookedUp: IncomingMessage | null = null;
  const app = await createApp({
    env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8', ...over.env },
    port: 0, webRoot: dir, engine: new FakeEngine(),
    localSignIn: {
      available: over.dialog ?? true,
      owner: async (req) => { looking++; lookedUp = req; try { const o = owner; if (hold) await hold; return o; } finally { looking--; } },
      dialog: (digits, signal) => new Promise((answer) => { asked.push({ digits, answer }); signal.addEventListener('abort', () => answer('deny')); }),
    },
  });
  const base = `http://127.0.0.1:${app.port}`;
  const page = { 'content-type': 'application/json', origin: base, 'sec-fetch-site': 'same-origin' };
  return {
    base, asked, page,
    setOwner: (o: PeerOwner) => { owner = o; },
    /** Account lookups under way now. */
    looking: () => looking,
    /** The server has seen the connection of the last lookup close (the page gone). */
    lookupGone: () => lookedUp?.socket.destroyed === true,
    holdLookups: () => { let release!: () => void; hold = new Promise((r) => { release = r; }); return () => { hold = null; release(); }; },
    available: async () => ((await (await fetch(`${base}/api/local-sign-in`)).json()) as { available: boolean }).available,
    open: (headers: Record<string, string> = page) => fetch(`${base}/api/local-sign-in`, { method: 'POST', headers, body: '{}' }),
    wait: (id: string, headers: Record<string, string> = page) => fetch(`${base}/api/local-sign-in/wait`, { method: 'POST', headers, body: JSON.stringify({ id }) }),
    close: async () => { await app.close(); await cleanup(); },
  };
}
const settle = () => new Promise((d) => setTimeout(d, 20));
/** The dialog has been asked `n` times: what the page waits for, however long it takes. */
const askedTimes = (s: { asked: unknown[] }, n: number) => until(() => s.asked.length >= n, `question ${n}`);

test('where it exists: a desktop Battuta of one person; never a server, a container or one with a people layer', () => {
  assert.equal(localSignInEnabled({ container: false, publicOrigin: undefined, extension: false, onePersonSignIn: true }), true);
  assert.equal(localSignInEnabled({ container: true, publicOrigin: undefined, extension: false, onePersonSignIn: true }), false);
  assert.equal(localSignInEnabled({ container: false, publicOrigin: 'https://battuta.example.com', extension: false, onePersonSignIn: true }), false);
  assert.equal(localSignInEnabled({ container: false, publicOrigin: undefined, extension: true, onePersonSignIn: true }), false, 'any extension, even one that takes codes');
  assert.equal(localSignInEnabled({ container: false, publicOrigin: undefined, extension: false, onePersonSignIn: false }), false);
});

test('the button: shown on this machine with a dialog; not in a container, at a public address or without one', async () => {
  for (const [over, want] of [[{}, true], [{ dialog: false }, false], [{ env: { BATTUTA_CONTAINER: '1' } }, false], [{ env: { BATTUTA_PUBLIC_URL: 'https://battuta.example.com' } }, false]] as const) {
    const s = await start(over);
    try { assert.equal(await s.available(), want, JSON.stringify(over)); } finally { await s.close(); }
  }
  const s = await start({ env: { BATTUTA_PUBLIC_URL: 'https://battuta.example.com' } });
  try { const st = (await s.open()).status; assert.ok([401, 404, 405].includes(st), `not even the route at a public address: ${st}`); assert.equal(s.asked.length, 0); } finally { await s.close(); }
});

test('«Permitir»: the digits shown on the page are the dialog\'s, and the session works', async () => {
  const s = await start();
  try {
    const r = await s.open();
    assert.equal(r.status, 200);
    const { id, digits } = (await r.json()) as { id: string; digits: string };
    assert.match(digits, /^\d{4}$/);
    assert.equal(s.asked.length, 0, 'the question opens when the page waits');
    const w = s.wait(id);
    await askedTimes(s, 1);
    assert.equal(s.asked[0]!.digits, digits);
    s.asked[0]!.answer('allow');
    const res = await w;
    assert.equal(res.status, 200);
    const { session } = (await res.json()) as { session: string };
    assert.equal((await fetch(`${s.base}/api/state`, { headers: { 'x-battuta-session': session } })).status, 200);
  } finally { await s.close(); }
});

test('another id, or the same one used again: no session', async () => {
  const s = await start();
  try {
    const { id } = (await (await s.open()).json()) as { id: string };
    assert.equal((await s.wait(`${id.slice(1)}x`)).status, 404);
    const w = s.wait(id);
    await askedTimes(s, 1);
    s.asked[0]!.answer('allow');
    assert.equal((await w).status, 200);
    assert.equal((await s.wait(id)).status, 404);
  } finally { await s.close(); }
});

test('«No permitir» or no answer: no session', async () => {
  const s = await start();
  try {
    let { id } = (await (await s.open()).json()) as { id: string };
    let w = s.wait(id);
    await askedTimes(s, 1);
    s.asked[0]!.answer('deny');
    let res = await w;
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: 'denied' });
    ({ id } = (await (await s.open()).json()) as { id: string });
    w = s.wait(id);
    await askedTimes(s, 2);
    s.asked[1]!.answer('timeout');
    res = await w;
    assert.equal(res.status, 408);
    assert.equal(((await res.json()) as { session?: string }).session, undefined);
  } finally { await s.close(); }
});

test('another site, no origin, another account or not knowing: refused before any question, and nothing counted', async () => {
  const s = await start();
  try {
    const refused: Record<string, string>[] = [
      { 'content-type': 'application/json' }, // no Origin: not a page
      { ...s.page, origin: 'https://evil.example' },
      { ...s.page, 'sec-fetch-site': 'cross-site' },
      { ...s.page, 'sec-fetch-site': 'same-site' },
      { ...s.page, 'x-forwarded-for': '10.0.0.4' },
    ];
    for (let i = 0; i < 20; i++) for (const h of refused) assert.equal((await s.open(h)).status, 403, JSON.stringify(h));
    s.setOwner('other');
    for (let i = 0; i < 10; i++) assert.deepEqual(await (await s.open()).json(), { error: 'not-local' });
    s.setOwner('unknown');
    const unknown = await s.open();
    assert.equal(unknown.status, 403);
    assert.deepEqual(await unknown.json(), { error: 'unknown-user' });
    assert.equal(s.asked.length, 0, 'no question shown');
    s.setOwner('same');
    const r = await s.open();
    assert.equal(r.status, 200, 'the person still gets in');
    const { id } = (await r.json()) as { id: string };
    // The wait is checked the same way: the id alone, from elsewhere, is not enough.
    assert.equal((await s.wait(id, { 'content-type': 'application/json' })).status, 403);
    assert.equal((await s.wait(id, { ...s.page, origin: 'https://evil.example' })).status, 403);
    s.setOwner('other');
    assert.equal((await s.wait(id)).status, 403);
    s.setOwner('same');
    const w = s.wait(id);
    await askedTimes(s, 1);
    s.asked[0]!.answer('allow');
    assert.equal((await w).status, 200, 'the refused waits did not use the id');
  } finally { await s.close(); }
});

test('one question at a time, five every ten minutes', async () => {
  const s = await start();
  try {
    const { id } = (await (await s.open()).json()) as { id: string };
    const busy = await s.open();
    assert.equal(busy.status, 409);
    assert.deepEqual(await busy.json(), { error: 'busy' });
    let w = s.wait(id);
    await askedTimes(s, 1);
    s.asked[0]!.answer('deny');
    await w;
    for (let i = 1; i < 5; i++) {
      const next = (await (await s.open()).json()) as { id: string };
      w = s.wait(next.id);
      await askedTimes(s, i + 1);
      s.asked[i]!.answer('deny');
      await w;
    }
    const many = await s.open();
    assert.equal(many.status, 429);
    assert.deepEqual(await many.json(), { error: 'too-many' });
    assert.equal(s.asked.length, 5);
  } finally { await s.close(); }
});

test('a dialog that cannot be shown: said, and the button gone for a while', async () => {
  const s = await start();
  try {
    const { id } = (await (await s.open()).json()) as { id: string };
    const w = s.wait(id);
    await askedTimes(s, 1);
    s.asked[0]!.answer('unavailable');
    const res = await w;
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: 'unavailable' });
    assert.equal(await s.available(), false);
  } finally { await s.close(); }
});

test('the page gone while its account is being checked: no question opens, and the turn is free again', async () => {
  const s = await start();
  try {
    const { id } = (await (await s.open()).json()) as { id: string };
    const release = s.holdLookups();
    const gone = new AbortController();
    const w = fetch(`${s.base}/api/local-sign-in/wait`, { method: 'POST', headers: s.page, body: JSON.stringify({ id }), signal: gone.signal }).catch(() => null);
    await until(() => s.looking() === 1, 'the account lookup');
    gone.abort();
    await until(() => s.lookupGone(), 'the server to see the page gone');
    release();
    await w;
    await until(() => s.looking() === 0, 'the lookup to end');
    await settle();
    assert.equal(s.asked.length, 0, 'never shown');
    assert.equal((await s.open()).status, 200, 'not busy');
  } finally { await s.close(); }
});

test('account lookups have a cap: more at once are refused, without taking the turn', async () => {
  const s = await start();
  try {
    const release = s.holdLookups();
    const held = [s.open(), s.open()];
    await until(() => s.looking() === 2, 'two account lookups');
    const third = await s.open();
    assert.equal(third.status, 409);
    assert.deepEqual(await third.json(), { error: 'busy' }, 'said as a request already under way, not as too many');
    release();
    const done = await Promise.all(held);
    assert.deepEqual(done.map((r) => r.status).sort(), [200, 409], 'one took the turn, the other found it busy');
  } finally { await s.close(); }
});
