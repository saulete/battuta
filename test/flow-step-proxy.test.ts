import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connect, createServer } from 'node:net';
import { networkInterfaces } from 'node:os';
import { addressProblem, canonicalAddress, siteAllowed, startStepProxy } from '../src/system/flow-step/index.ts';

/**
 * Battuta's proxy for a code step that goes out (spec 6, «Pasos que salen a internet»): the rules on
 * the address it would connect to and on the step's sites, and a tunnel through it. The network is
 * this computer's own address standing for another machine; nothing goes to the internet.
 */

const none = new Set<string>();

test('the address: never this computer in any spelling, nor a cloud\'s metadata; a private network only with the setting', () => {
  const own = new Set(['192.168.1.146']);
  // This computer in every spelling: mapped IPv6 in hex or dotted, IPv4-compatible, zeros written out,
  // brackets, capitals, and its network address written inside an IPv6.
  for (const a of [
    '127.0.0.1', '127.8.9.1', '::1', '[::1]', '0000::0001', '0:0:0:0:0:0:0:1', '::', '0.0.0.0', '::ffff:127.0.0.1', '::FFFF:7F00:1',
    '[::ffff:7f00:1]', '0:0:0:0:0:ffff:7f00:1', '::7f00:1', '192.168.1.146', '::ffff:c0a8:192', '[::ffff:192.168.1.146]',
  ]) {
    assert.match(addressProblem(a, { allowPrivate: true, own }) ?? '', /this computer/, a);
  }
  // Its own IPv6 address, written another way than the system gave it.
  assert.match(addressProblem('2001:db8:0:0:0:0:0:7', { allowPrivate: true, own: new Set(['2001:db8::7']) }) ?? '', /this computer/);
  for (const a of ['169.254.169.254', '100.100.100.200', 'fd00:ec2::254', 'fe80::1', 'FE80::1', '::ffff:169.254.169.254', '::ffff:a9fe:a9fe', '::ffff:6464:64c8']) {
    assert.match(addressProblem(a, { allowPrivate: true, own: none }) ?? '', /metadata|link-local/, a);
  }
  for (const a of ['10.0.0.5', '172.16.3.4', '192.168.1.20', 'fd12::3', '::ffff:10.1.2.3']) {
    assert.match(addressProblem(a, { allowPrivate: false, own: none }) ?? '', /private network/, a);
    assert.equal(addressProblem(a, { allowPrivate: true, own: none }), null, `${a} with the setting`);
  }
  for (const a of ['93.184.215.14', '2606:2800:21f:cb07:6820:80da:af6b:8b2c']) assert.equal(addressProblem(a, { allowPrivate: false, own: none }), null, a);
});

test('an address in its canonical form: IPv6 as the URL standard writes it, an IPv4 inside one as that IPv4', () => {
  assert.equal(canonicalAddress('[::ffff:7f00:1]'), '127.0.0.1');
  assert.equal(canonicalAddress('::FFFF:192.168.1.146'), '192.168.1.146');
  assert.equal(canonicalAddress('0000:0000::0001'), '::1');
  assert.equal(canonicalAddress('2606:2800:021f:cb07:6820:80da:af6b:8b2c'), '2606:2800:21f:cb07:6820:80da:af6b:8b2c');
  assert.equal(canonicalAddress('fe80::1%en0'), 'fe80::1');
  assert.equal(canonicalAddress('93.184.215.14'), '93.184.215.14');
});

test('the sites: a name is itself, *.name is it and what is under it, never a name that only ends the same', () => {
  assert.ok(siteAllowed('api.ejemplo.es', ['api.ejemplo.es']));
  assert.ok(siteAllowed('API.ejemplo.es.', ['api.ejemplo.es']));
  assert.ok(!siteAllowed('ejemplo.es', ['api.ejemplo.es']));
  assert.ok(siteAllowed('ejemplo.es', ['*.ejemplo.es']));
  assert.ok(siteAllowed('a.b.ejemplo.es', ['*.ejemplo.es']));
  assert.ok(!siteAllowed('malejemplo.es', ['*.ejemplo.es']));
  assert.ok(!siteAllowed('ejemplo.es.mal.com', ['*.ejemplo.es']));
  assert.ok(siteAllowed('cualquier.cosa', 'any'));
});

const KEY = 'clave-del-paso';

/** A CONNECT through the proxy with the step's key (or another, or none): what it answered first, and what came through the tunnel. */
function tunnel(port: number, to: string, key: string | null = KEY): Promise<string> {
  const auth = key === null ? '' : `Proxy-Authorization: Basic ${Buffer.from(`step:${key}`).toString('base64')}\r\n`;
  return new Promise((done, fail) => {
    const s = connect(port, '127.0.0.1', () => s.write(`CONNECT ${to} HTTP/1.1\r\nHost: ${to}\r\n${auth}\r\n`));
    let got = '';
    s.on('data', (b) => { got += b.toString(); if (/hola/.test(got) || /^HTTP\/1\.1 [45]/.test(got)) s.end(); });
    s.on('close', () => done(got));
    s.on('error', fail);
    s.setTimeout(5000, () => s.destroy(new Error('timed out')));
  });
}

test('a tunnel through the proxy reaches what the rules let through, and says why when they do not', async (t) => {
  const ip = Object.values(networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal)?.address;
  if (!ip) { t.skip('this computer has no address on a network'); return; }
  const far = createServer((c) => c.end('hola desde la red'));
  await new Promise<void>((r) => far.listen(0, '0.0.0.0', r));
  const farPort = (far.address() as { port: number }).port;
  const resolve = async (h: string) => (h === 'privado.test' ? [ip] : h === 'doble.test' ? ['93.184.215.14', '10.0.0.1'] : []);
  let allow = true;
  const proxy = await startStepProxy({ sites: 'any', allowPrivate: () => allow, resolve, own: () => none, key: KEY }, 'tcp');
  const listed = await startStepProxy({ sites: ['privado.test', 'doble.test', '*.local.test'], allowPrivate: () => allow, resolve, own: () => none, key: KEY }, 'tcp');
  try {
    assert.match(await tunnel(proxy.port!, `privado.test:${farPort}`), /^HTTP\/1\.1 200[\s\S]*hola desde la red/);
    // Only its step: another program on this computer, without the key or with another, is refused.
    assert.match(await tunnel(proxy.port!, `privado.test:${farPort}`, null), /^HTTP\/1\.1 407/);
    assert.match(await tunnel(proxy.port!, `privado.test:${farPort}`, 'otra'), /^HTTP\/1\.1 407/);
    // This computer written as a mapped IPv6, in any spelling: refused before anything connects.
    for (const to of [`[::ffff:7f00:1]:${farPort}`, `[::ffff:127.0.0.1]:${farPort}`, `[0:0:0:0:0:ffff:7f00:1]:${farPort}`]) {
      assert.match(await tunnel(proxy.port!, to), /^HTTP\/1\.1 403[\s\S]*this computer/, to);
    }
    allow = false;
    assert.match(await tunnel(proxy.port!, `privado.test:${farPort}`), /^HTTP\/1\.1 403[\s\S]*private network/, 'the setting is read at each connection');
    assert.match(await tunnel(listed.port!, `doble.test:443`), /^HTTP\/1\.1 403[\s\S]*private network/, 'a name with one private answer is refused whole');
    assert.match(await tunnel(listed.port!, `otro.test:443`), /^HTTP\/1\.1 403[\s\S]*not one of the sites/);
    assert.match(await tunnel(proxy.port!, `127.0.0.1:${farPort}`), /^HTTP\/1\.1 403/);
    assert.match(await tunnel(listed.port!, `nada.local.test:443`), /^HTTP\/1\.1 403[\s\S]*could not be resolved/);
  } finally {
    await proxy.close();
    await listed.close();
    far.close();
  }
});
