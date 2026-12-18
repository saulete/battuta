import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, connect, type Socket } from 'node:net';
import { ownerFromLsof, ownerFromProcNet, peerOwner } from '../src/system/peer-owner.ts';

/**
 * Which account opened a connection to Battuta (spec 4): «Entrar en este equipo» only shows its
 * question to a browser of the account Battuta runs as. Another account of the same machine reaches
 * 127.0.0.1 too, so the dialog would otherwise appear on this person's screen at another's request.
 * Not knowing is a no, and so is a lookup that takes too long.
 */
const PEER = 52000;
const SERVER = 4317;
const hex4 = (n: number) => n.toString(16).toUpperCase().padStart(4, '0');
const row = (local: string, remote: string, state: string, uid: number) => `   3: ${local} ${remote} ${state} 00000000:00000000 00:00000000 00000000  ${uid}        0 81234 1 0000000000000000 20 4 30 10 -1`;
const HEAD = '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode';

test('Linux: the uid of the client\'s end, established, in /proc/net/tcp or tcp6', () => {
  const tcp = [HEAD,
    row(`0100007F:${hex4(SERVER)}`, `0100007F:${hex4(PEER)}`, '01', 1000), // Battuta's own end of it
    row(`0100007F:${hex4(PEER)}`, `0100007F:${hex4(SERVER)}`, '01', 1001),
  ].join('\n');
  assert.equal(ownerFromProcNet(tcp, PEER, SERVER), 1001);
  const tcp6 = [HEAD, row(`0000000000000000FFFF00000100007F:${hex4(PEER)}`, `0000000000000000FFFF00000100007F:${hex4(SERVER)}`, '01', 1002)].join('\n');
  assert.equal(ownerFromProcNet(tcp6, PEER, SERVER), 1002);
  assert.equal(ownerFromProcNet([HEAD, row(`0100007F:${hex4(PEER)}`, `0100007F:${hex4(SERVER)}`, '06', 1001)].join('\n'), PEER, SERVER), null, 'not established');
  assert.equal(ownerFromProcNet([HEAD, row(`0100007F:${hex4(PEER)}`, `0100007F:${hex4(SERVER + 1)}`, '01', 1001)].join('\n'), PEER, SERVER), null, 'to another port');
  assert.equal(ownerFromProcNet(`${HEAD}\ngarbage`, PEER, SERVER), null);
  // Another account's connection to another host with the same pair of ports, listed first.
  const elsewhere = [HEAD,
    row(`0A000005:${hex4(PEER)}`, `5DB8D822:${hex4(SERVER)}`, '01', 1000),
    row(`0100007F:${hex4(PEER)}`, `0100007F:${hex4(SERVER)}`, '01', 1001),
  ].join('\n');
  assert.equal(ownerFromProcNet(elsewhere, PEER, SERVER), 1001, 'only both ends at 127.0.0.1');
  assert.equal(ownerFromProcNet([HEAD, row(`0A000005:${hex4(PEER)}`, `5DB8D822:${hex4(SERVER)}`, '01', 1000)].join('\n'), PEER, SERVER), null);
});

test('macOS: lsof\'s fields, only the socket whose own end is the client\'s', () => {
  const out = [
    'p100', 'u501', 'f13', `n127.0.0.1:${SERVER}->127.0.0.1:${PEER}`, // Battuta's own end
    'p200', 'u502', 'f40', `n127.0.0.1:${PEER}->127.0.0.1:${SERVER}`,
  ].join('\n');
  assert.equal(ownerFromLsof(out, PEER, SERVER), 502);
  assert.equal(ownerFromLsof(['p100', 'u501', 'f13', `n127.0.0.1:${SERVER}->127.0.0.1:${PEER}`].join('\n'), PEER, SERVER), null, 'only Battuta\'s end: not known');
  assert.equal(ownerFromLsof('', PEER, SERVER), null);
  assert.equal(ownerFromLsof(['p100', 'u501', 'p200', 'f40', `n127.0.0.1:${PEER}->127.0.0.1:${SERVER}`].join('\n'), PEER, SERVER), null, 'a process without its uid line is not taken as the one before');
});

test('same, other or unknown: a lookup that fails or takes too long is unknown', async () => {
  const tcp = (uid: number) => [HEAD, row(`0100007F:${hex4(PEER)}`, `0100007F:${hex4(SERVER)}`, '01', uid)].join('\n');
  const linux = (text: string) => ({ platform: 'linux' as const, uid: 1000, readFile: async (f: string) => (f.endsWith('tcp') ? text : HEAD) });
  assert.equal(await peerOwner(PEER, SERVER, linux(tcp(1000))), 'same');
  assert.equal(await peerOwner(PEER, SERVER, linux(tcp(1001))), 'other');
  assert.equal(await peerOwner(PEER, SERVER, linux(HEAD)), 'unknown');
  assert.equal(await peerOwner(PEER, SERVER, { platform: 'linux', uid: 1000, readFile: async () => { throw new Error('EACCES'); } }), 'unknown');

  const mac = (stdout: string, code = 0) => ({ platform: 'darwin' as const, uid: 501, run: async () => ({ code, stdout, timedOut: false }) });
  assert.equal(await peerOwner(PEER, SERVER, mac(`p2\nu501\nf4\nn127.0.0.1:${PEER}->127.0.0.1:${SERVER}`)), 'same');
  assert.equal(await peerOwner(PEER, SERVER, mac(`p2\nu502\nf4\nn127.0.0.1:${PEER}->127.0.0.1:${SERVER}`)), 'other');
  assert.equal(await peerOwner(PEER, SERVER, mac('', 1)), 'unknown');
  assert.equal(await peerOwner(PEER, SERVER, { platform: 'darwin', uid: 501, run: async () => ({ code: null, stdout: `p2\nu501\nf4\nn127.0.0.1:${PEER}->127.0.0.1:${SERVER}`, timedOut: true }) }), 'unknown', 'too slow');

  const win = (stdout: string, timedOut = false) => ({ platform: 'win32' as const, env: { SystemRoot: 'C:\\Windows' }, run: async () => ({ code: 0, stdout, timedOut }) });
  assert.equal(await peerOwner(PEER, SERVER, win('same\r\n')), 'same');
  assert.equal(await peerOwner(PEER, SERVER, win('other\r\n')), 'other');
  assert.equal(await peerOwner(PEER, SERVER, win('unknown\r\n')), 'unknown');
  assert.equal(await peerOwner(PEER, SERVER, win('same, I think')), 'unknown');
  assert.equal(await peerOwner(PEER, SERVER, win('same', true)), 'unknown');
  assert.equal(await peerOwner(PEER, SERVER, { ...win('same'), env: {} }), 'unknown', 'no system folder: no guessed PowerShell');
  assert.equal(await peerOwner(PEER, SERVER, { platform: 'freebsd' }), 'unknown');
});

test('on this machine, a connection this process opened is its own account', { skip: !['darwin', 'linux'].includes(process.platform) && 'lsof or /proc only on macOS and Linux' }, async () => {
  let accepted!: (s: Socket) => void;
  const got = new Promise<Socket>((r) => { accepted = r; });
  const server = createServer(accepted).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const port = (server.address() as { port: number }).port;
  const client = connect(port, '127.0.0.1');
  const s = await got;
  try {
    assert.equal(await peerOwner(s.remotePort!, port), 'same');
  } finally { client.destroy(); s.destroy(); server.close(); }
});
