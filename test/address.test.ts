import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { isAlwaysBlocked, isCloudMetadata, isLocalHost, safeAddress, safeRemoteAddress } from '../src/shared/address.ts';
import { Connectors } from '../src/core/connectors.ts';
import { Access } from '../src/core/access.ts';
import { tempDir } from './helpers.ts';

test('a provider address: https anywhere, http only on this machine', () => {
  assert.doesNotThrow(() => safeAddress('https://api.example.com/v1'));
  assert.doesNotThrow(() => safeAddress('http://127.0.0.1:11434/v1'));
  assert.doesNotThrow(() => safeAddress('http://localhost:8080'));
  assert.throws(() => safeAddress('http://api.example.com/v1'), /bad-address/);
  assert.throws(() => safeAddress('ftp://api.example.com'), /bad-address/);
});

test('this machine by name: 127/8 only as a dotted IPv4, never a public name that starts with 127.', () => {
  for (const h of ['localhost', 'a.localhost', '127.0.0.1', '127.9.8.7', '::1', '[::1]', '0.0.0.0', 'host.docker.internal']) assert.equal(isLocalHost(h), true, h);
  for (const h of ['127.attacker.example', '127.0.0.1.attacker.example', '127.0.0', '127.0.0.256', '1270.0.0.1', 'example.com']) assert.equal(isLocalHost(h), false, h);
  // Plain http to such a name is another machine's: refused.
  assert.throws(() => safeAddress('http://127.attacker.example/v1'), /bad-address/);
});

test('a remote connector: a private network is refused unless it is this machine', () => {
  assert.doesNotThrow(() => safeRemoteAddress('https://mcp.example.com/mcp'));
  assert.doesNotThrow(() => safeRemoteAddress('http://127.0.0.1:3000/mcp', { sensitive: true }));
  assert.throws(() => safeRemoteAddress('http://mcp.example.com/mcp'), /bad-address/);
  assert.throws(() => safeRemoteAddress('https://10.0.0.5/mcp'), /private-address/);
  assert.throws(() => safeRemoteAddress('https://192.168.1.5/mcp'), /private-address/);
  assert.throws(() => safeRemoteAddress('https://169.254.169.254/latest/meta-data'), /private-address/);
  assert.throws(() => safeRemoteAddress('https://metadata.google.internal'), /private-address/);
  assert.throws(() => safeRemoteAddress('https://[fd00::1]/mcp'), /private-address/);
  // The IPv4-mapped and NAT64 spellings, and a final dot on a local or internal name, do not slip by.
  for (const url of ['https://[::ffff:10.0.0.1]/mcp', 'https://[::ffff:169.254.169.254]/mcp', 'https://[::ffff:127.0.0.1]/mcp', 'https://[::ffff:7f00:1]/mcp', 'https://[64:ff9b::a9fe:a9fe]/mcp', 'https://[64:ff9b:0:0:0:0:a9fe:a9fe]/mcp', 'https://[::a00:1]/mcp', 'https://[2002:a00:1::]/mcp', 'https://[64:ff9b:1::a00:1]/mcp', 'https://[::ffff:0:10.0.0.1]/mcp', 'https://[fec0::1]/mcp', 'https://foo.internal./mcp', 'https://localhost./mcp']) {
    assert.throws(() => safeRemoteAddress(url), /private-address/, url);
  }
  // The person may allow a connector on their own network: private and link-local, never metadata.
  assert.doesNotThrow(() => safeRemoteAddress('https://10.0.0.5/mcp', { allowPrivate: true }));
  assert.doesNotThrow(() => safeRemoteAddress('https://[2002:a00:1::]/mcp', { allowPrivate: true }));
  for (const url of ['https://169.254.1.1/mcp', 'https://[fe80::1]/mcp', 'https://[::ffff:169.254.1.1]/mcp']) {
    assert.doesNotThrow(() => safeRemoteAddress(url, { allowPrivate: true }), url);
  }
  for (const url of ['https://169.254.169.254/mcp', 'https://169.254.170.23/mcp', 'https://metadata.google.internal/mcp', 'https://[fd00:ec2::254]/mcp', 'https://[fd00:ec2::23]/mcp', 'https://100.100.100.200/mcp']) {
    assert.throws(() => safeRemoteAddress(url, { allowPrivate: true }), /private-address/, url);
  }
  // An account on a public server cannot send its requests to this machine.
  assert.throws(() => safeRemoteAddress('http://127.0.0.1:1234/token', { allowLocal: false }), /local-address/);
  assert.throws(() => safeRemoteAddress('http://localhost:1234/token', { allowLocal: false }), /local-address/);
  assert.throws(() => safeRemoteAddress('https://user:key@mcp.example.com/mcp'), /bad-address/);
});

test('on a server, this computer and the container\'s host are a private network: reached only with the switch on', async () => {
  const { dir, cleanup } = await tempDir();
  let allowed = false;
  try {
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const server = new Connectors(join(dir, 'server.json'), { access, autoDetect: false, localIsPrivate: true, allowPrivateNetworks: () => allowed });
    await server.load();
    try {
      for (const [name, url] of [['a', 'http://localhost:9000/mcp'], ['b', 'http://127.0.0.1:9000/mcp'], ['c', 'https://host.docker.internal/mcp']] as const) {
        await assert.rejects(server.addRemote(name, url), /private network/, url);
      }
      allowed = true;
      await server.addRemote('host', 'https://host.docker.internal/mcp');
      assert.deepEqual(server.enabled('/p'), ['host']);
    } finally { await server.close(); }
    // On the person's own computer, as before: a server of theirs on it is no private network.
    const desk = new Connectors(join(dir, 'desk.json'), { access, autoDetect: false });
    await desk.load();
    try { await desk.addRemote('local', 'http://localhost:9000/mcp'); } finally { await desk.close(); }
  } finally { await cleanup(); }
});

test('cloud metadata addresses outside link-local are always blocked, in any spelling', () => {
  for (const host of ['169.254.169.254', '169.254.170.23', '100.100.100.200', 'fd00:ec2::254', 'fd00:ec2::23', 'FD00:EC2:0:0:0:0:0:254', '[fd00:ec2::254]', '::169.254.169.254', '::ffff:169.254.169.254', '::ffff:100.100.100.200', 'fe80::1']) {
    assert.equal(isAlwaysBlocked(host), true, host);
  }
  for (const host of ['100.100.100.201', 'fd00:ec2::255', '192.0.2.10', '::192.0.2.10', 'imap.example.com']) {
    assert.equal(isAlwaysBlocked(host), false, host);
  }
});

test('cloud metadata is the only address a connector never opens, even when it allows private networks', () => {
  for (const host of ['169.254.169.254', '169.254.170.2', '169.254.170.23', '169.254.0.23', '100.100.100.200', 'fd00:ec2::254', 'fd00:ec2::23', 'FD00:EC2:0:0:0:0:0:254', '[fd00:ec2::254]', '::ffff:169.254.169.254', '::ffff:100.100.100.200', 'metadata', 'metadata.google.internal', 'foo.metadata.google.internal']) {
    assert.equal(isCloudMetadata(host), true, host);
  }
  for (const host of ['169.254.1.1', 'fe80::1', '100.100.100.201', 'fd00:ec2::255', '192.0.2.10', 'imap.example.com']) {
    assert.equal(isCloudMetadata(host), false, host);
  }
});

test('a remote connector does not follow a redirect to another origin', async () => {
  const { dir, cleanup } = await tempDir();
  let otherHits = 0;
  const other = createServer((_req, res) => { otherHits++; res.writeHead(500); res.end(); });
  await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
  const otherUrl = `http://127.0.0.1:${(other.address() as AddressInfo).port}/mcp`;
  const first = createServer((_req, res) => { res.writeHead(302, { location: otherUrl }); res.end(); });
  await new Promise<void>((resolve) => first.listen(0, '127.0.0.1', resolve));
  const firstUrl = `http://127.0.0.1:${(first.address() as AddressInfo).port}/mcp`;
  try {
    const access = new Access(join(dir, 'access.json'), 'p1');
    await access.load();
    const c = new Connectors(join(dir, 'connectors-v2.json'), { access, startMs: 5000 });
    await c.load();
    try {
      await assert.rejects(c.addRemote('private', 'https://10.0.0.5/mcp'), /private network/);
      await assert.rejects(c.addRemote('plain', 'http://example.com/mcp'), /bad url/);
      await assert.rejects(c.addRemote('keyed-plain', 'http://example.com/mcp', { auth: 'key' }), /bad url/);
      await assert.rejects(c.addRemote('in-url', 'https://example.com/mcp?token=abc'), /key never goes in the url/);
      // The setting allows a server on the person's own network; it is off of series.
      const lan = new Connectors(join(dir, 'lan.json'), { access, allowPrivateNetworks: true });
      await lan.load();
      await lan.addRemote('lan', 'https://10.0.0.5/mcp');
      await lan.addRemote('link', 'https://169.254.1.1/mcp');
      await assert.rejects(lan.addRemote('meta', 'https://169.254.169.254/mcp'), /private network/);
      assert.deepEqual(lan.enabled('/p'), ['lan', 'link']);
      await lan.close();
      await c.addRemote('redir', firstUrl);
      await assert.rejects(c.probe('redir'));
      assert.equal(otherHits, 0, 'the other origin was never asked');
    } finally { await c.close(); }
  } finally {
    await new Promise<void>((resolve) => first.close(() => resolve()));
    await new Promise<void>((resolve) => other.close(() => resolve()));
    await cleanup();
  }
});
