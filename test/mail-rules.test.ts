import assert from 'node:assert/strict';
import test from 'node:test';
import { applyMailRules, DEFAULT_MAIL_RULES, parseAuthResults, type MailRuleSettings } from '../src/core/mail/rules.ts';
import type { MailAddress } from '../src/shared/mail.ts';

const address = (value: string): MailAddress => ({ name: null, address: value });

function input(
  headers: Record<string, string | string[]>,
  o: {
    subject?: string;
    folder?: string;
    from?: string;
    fromName?: string | null;
    aliases?: string[];
    authservId?: string | null;
    settings?: Partial<MailRuleSettings>;
    corrections?: { value: string; important: boolean }[];
    flags?: string[];
    fromGroup?: boolean;
    fromCount?: number;
    threadKey?: string;
    known?: {
      written?: Iterable<string>;
      threads?: Map<string, { replied?: Iterable<string>; important?: Iterable<string> }>;
    };
  } = {},
) {
  const from = o.from === '' ? null : address(o.from ?? 'ana@example.com');
  const all = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, Array.isArray(v) ? v : [v]]));
  if (!('from' in all) && from) {
    const name = o.fromName ? `"${o.fromName}" ` : '';
    all.from = [`${name}<${from.address}>`];
  }
  return {
    from: from ? { ...from, name: o.fromName ?? null } : null,
    headers: all,
    subject: o.subject ?? '',
    folder: o.folder ?? 'INBOX',
    flags: o.flags ?? [],
    fromGroup: o.fromGroup ?? false,
    fromCount: o.fromCount ?? 1,
    account: {
      address: 'ana@example.com',
      aliases: o.aliases ?? [],
      ...(o.authservId === null ? {} : { authservId: o.authservId ?? 'mx.example' }),
    },
    settings: { ...DEFAULT_MAIL_RULES, ...o.settings },
    corrections: o.corrections ?? [],
    ...(o.threadKey ? { threadKey: o.threadKey } : {}),
    ...(o.known ? {
      known: {
        ...(o.known.written ? { written: new Set(o.known.written) } : {}),
        ...(o.known.threads ? {
          threads: new Map([...o.known.threads].map(([key, people]) => [key, {
            ...(people.replied ? { replied: new Set(people.replied) } : {}),
            ...(people.important ? { important: new Set(people.important) } : {}),
          }])),
        } : {}),
      },
    } : {}),
  };
}

test('own mail is self only with an aligned pass; without it is auth, never normal', () => {
  const pass = { 'authentication-results': 'mx.example; dmarc=pass header.from=example.com' };
  assert.equal(applyMailRules(input(pass)).category, 'self');
  assert.equal(applyMailRules(input({})).category, 'auth', 'no header is not verified');
  assert.equal(applyMailRules(input({ 'received-spf': 'pass (mx.example: domain of ana@example.com) client-ip=1.2.3.4' })).category, 'auth', 'SPF alone does not verify');
  assert.equal(applyMailRules(input({ 'authentication-results': 'other.example; dmarc=pass header.from=example.com' })).category, 'auth', 'another authserv-id is not trusted');
  assert.equal(applyMailRules(input(pass, { authservId: null })).category, 'auth', 'without a known id nothing verifies');
  assert.equal(applyMailRules(input({ 'authentication-results': 'mx.example; dkim=pass header.d=example.com' })).category, 'self');
  assert.equal(applyMailRules(input({ 'authentication-results': 'mx.example; dmarc=pass header.from=other.example' })).category, 'auth');
  assert.equal(applyMailRules(input(pass, { aliases: ['ana@example.com'] })).category, 'self');
});

test('a copied battuta- Message-ID is not a reason to call a message ours: only an aligned pass is', () => {
  const mark = '<battuta-0123456789abcdef0123456789abcdef@example.com>';
  // A message from outside with our address and the mark of one we sent: replayed, not ours.
  assert.equal(applyMailRules(input({ 'message-id': mark })).category, 'auth', 'no pass from the server: auth');
  assert.equal(applyMailRules(input({ 'message-id': mark, 'authentication-results': 'mx.example; dmarc=pass header.from=example.com' })).category, 'self');
  assert.equal(applyMailRules(input({ 'message-id': mark }, { from: 'bea@other.example' })).category, 'normal', 'a foreign address is just that');
  assert.equal(applyMailRules(input({ 'message-id': mark, 'from': ['ana@example.com', 'bea@other.example'] })).category, 'auth', 'two From are never ours');
});

test('the authserv-id picks the highest trusted header, and only that one', () => {
  const forged = 'evil.example; dmarc=pass header.from=example.com';
  const real = 'mx.example; dmarc=fail header.from=example.com';
  assert.equal(applyMailRules(input({ 'authentication-results': [forged, real] })).category, 'auth');
  assert.equal(applyMailRules(input({ 'authentication-results': [forged] })).category, 'auth', 'the forged pass does not make it self');
  assert.equal(applyMailRules(input({
    'authentication-results': ['mx.example; dmarc=pass header.from=example.com', 'evil.example; dmarc=fail header.from=example.com'],
  })).category, 'self');
  assert.equal(applyMailRules(input({ 'authentication-results': forged }, { from: 'bea@other.example' })).category, 'normal', 'a forged header does not mark auth either');
});

test('authentication pairs each result with its domain and ignores a loose spf fail', () => {
  assert.equal(applyMailRules(input({
    'authentication-results': 'mx.example; dkim=fail header.d=example.com; dkim=pass header.d=evil.example',
  }, { from: 'bea@example.com' })).category, 'auth');
  assert.equal(applyMailRules(input({
    'authentication-results': 'mx.example; dmarc = fail header.from = example.com',
  }, { from: 'bea@example.com' })).category, 'auth');
  assert.equal(applyMailRules(input({
    'authentication-results': 'mx.example; dkim=fail header.d=example.com; dkim=pass header.d=example.com',
  }, { from: 'bea@example.com' })).category, 'normal', 'an aligned pass wins');
  assert.equal(applyMailRules(input({
    'authentication-results': 'mx.example; dkim=pass header.d=example.com; spf=fail smtp.mailfrom=other.example; dmarc=pass header.from=example.com',
  }, { from: 'bea@example.com' })).category, 'normal', 'a forward with an aligned pass is not auth');
  assert.equal(applyMailRules(input({
    'authentication-results': 'mx.example; spf=fail smtp.mailfrom=example.com',
  }, { from: 'bea@example.com' })).category, 'normal', 'a loose spf fail does not decide');
  assert.deepEqual(parseAuthResults('mx.example; dmarc = fail header.from = example.com')?.results[0], {
    method: 'dmarc', result: 'fail', props: new Map([['header.from', 'example.com']]), comments: '',
  });
});

test('spam uses the IMAP flags and exact folder names, not a path segment', () => {
  const other = { from: 'bea@example.com' };
  assert.equal(applyMailRules(input({}, { ...other, flags: ['\\Junk'] })).category, 'spam');
  assert.equal(applyMailRules(input({}, { ...other, flags: ['$Junk'] })).category, 'spam');
  assert.equal(applyMailRules(input({}, { ...other, folder: 'Junk E-mail' })).category, 'spam');
  assert.equal(applyMailRules(input({}, { ...other, folder: 'Correo no deseado' })).category, 'spam');
  assert.equal(applyMailRules(input({}, { ...other, folder: 'Projects/Bulk/2026' })).category, 'normal');
  assert.equal(applyMailRules(input({ 'x-spam-flag': 'YES' }, other)).category, 'spam');
  assert.equal(applyMailRules(input({ 'x-spam-status': 'Yes, score=8.1 required=5.0' }, other)).category, 'spam');
  assert.equal(applyMailRules(input({ 'x-spam-score': '99' }, other)).category, 'normal', 'the sender cannot set a score');
});

test('automatic mail is split into lists, service notices, replies and bounces', () => {
  const other = { from: 'bea@example.com' };
  // A list or an unsubscribe link is a bulletin; it never reaches the model.
  assert.equal(applyMailRules(input({ 'list-id': '<news.example>' }, other)).category, 'list');
  assert.equal(applyMailRules(input({ 'list-unsubscribe': '<mailto:unsubscribe@example.com>' }, other)).category, 'list');
  assert.equal(applyMailRules(input({ 'precedence': 'bulk' }, other)).category, 'list');
  // A no-reply that is not a list is a service notice: a bank invoice must reach the model.
  assert.equal(applyMailRules(input({}, { ...other, from: 'no-reply@example.com' })).category, 'notice');
  assert.equal(applyMailRules(input({}, { ...other, from: 'do-not-reply@example.com' })).category, 'notice');
  assert.equal(applyMailRules(input({}, { ...other, from: 'donotreply@example.com' })).category, 'notice');
  assert.equal(applyMailRules(input({ 'precedence': 'bulk' }, { ...other, from: 'no-reply@example.com' })).category, 'notice', 'a service notice keeps its way to the model');
  assert.equal(applyMailRules(input({}, { ...other, from: 'no-reply@example.com', settings: { serviceToModel: false } })).category, 'service', 'the switch off leaves it as a bulletin, not as a list');
  // Replies and bounces are normal, with what they are.
  assert.equal(applyMailRules(input({}, { ...other, subject: 'Auto: hola' })).category, 'reply');
  assert.equal(applyMailRules(input({}, { ...other, subject: 'Automatic reply: fuera' })).category, 'reply');
  assert.equal(applyMailRules(input({}, { ...other, subject: 'Fuera de la oficina' })).category, 'reply');
  assert.equal(applyMailRules(input({ 'auto-submitted': 'auto-replied' }, other)).category, 'reply');
  assert.equal(applyMailRules(input({ 'x-autoreply': 'yes' }, other)).category, 'reply');
  assert.equal(applyMailRules(input({}, { ...other, from: 'mailer-daemon@example.com' })).category, 'bounce');
  assert.equal(applyMailRules(input({}, { ...other, from: 'bounce+abc@example.com' })).category, 'bounce');
  assert.equal(applyMailRules(input({}, { ...other, from: 'postmaster@example.com' })).category, 'bounce');
  assert.equal(applyMailRules(input({ 'content-type': 'multipart/report; report-type=delivery-status' }, other)).category, 'bounce');
  assert.equal(applyMailRules(input({}, { ...other, from: 'bouncer.smith@example.com' })).category, 'normal');
  // auto-generated alone: a list wins, a no-reply is a notice, anyone else is a notice too (it is
  // not a reply: a bank's billing advice is exactly this) and the switch can leave it a bulletin.
  assert.equal(applyMailRules(input({ 'auto-submitted': 'auto-generated', 'list-id': '<news.example>' }, other)).category, 'list');
  assert.equal(applyMailRules(input({ 'auto-submitted': 'auto-generated' }, { ...other, from: 'no-reply@example.com' })).category, 'notice');
  assert.equal(applyMailRules(input({ 'auto-submitted': 'auto-generated' }, { ...other, from: 'notifications@banco.example' })).category, 'notice');
  assert.equal(applyMailRules(input({ 'auto-submitted': 'auto-generated' }, { ...other, from: 'notifications@banco.example', settings: { serviceToModel: false } })).category, 'service');
  // A list's sender starts with bounce: the list headers win, so it stays a bulletin.
  assert.equal(applyMailRules(input({ 'list-id': '<news.example>' }, { ...other, from: 'bounces+42@news.example' })).category, 'list');
  assert.equal(applyMailRules(input({}, { ...other, from: 'bounces+42@news.example' })).category, 'bounce');
  assert.equal(applyMailRules(input({ 'return-path': '<>' }, other)).category, 'normal', 'an empty return path alone is not enough');
  assert.equal(applyMailRules(input({ 'auto-submitted': 'auto-generated' }, { ...other, settings: { auto: false } })).category, 'normal');
});

test('two From or a group are suspicious; a display name shaped like an address is noted', () => {
  const two = input({
    from: ['Ana <ana@example.com>', 'Bea <bea@example.com>'],
    'authentication-results': 'mx.example; dmarc=pass header.from=example.com',
  });
  assert.equal(applyMailRules(two).category, 'auth', 'two From are never self');
  const group = input({ from: ['Equipo: ana@example.com, bea@example.com;'] }, { from: '' });
  assert.equal(applyMailRules(group).category, 'auth');
  const named = applyMailRules(input({ 'authentication-results': 'mx.example; dmarc=pass header.from=example.com' }, {
    from: 'evil@example.com', fromName: 'ana@example.com',
  }));
  assert.equal(named.category, 'normal');
  assert.ok(named.rules.includes('display-name-address'));
});

test('the authserv-id accepts a trailing dot and the RFC 8601 version, and auth off is respected', () => {
  assert.equal(applyMailRules(input({ 'authentication-results': 'mx.example. 1; dmarc=pass header.from=example.com' })).category, 'self');
  assert.equal(applyMailRules(input({ 'authentication-results': 'mx.example 1; dkim=pass header.d=example.com' })).category, 'self');
  const off = applyMailRules(input({}, { settings: { auth: false } }));
  assert.equal(off.category, 'normal', 'the auth switch off is respected even for own unverified mail');
  const own = applyMailRules(input({}, { authservId: null }));
  assert.equal(own.category, 'auth');
  assert.ok(own.rules.includes('auth:no-authserv-id'), 'the note says the verifying server is missing');
});

test('sent copies are not classified', () => {
  const pass = { 'authentication-results': 'mx.example; dmarc=pass header.from=example.com' };
  assert.deepEqual(applyMailRules(input(pass, { folder: 'Sent' })), { category: 'normal', rules: [] });
  assert.deepEqual(applyMailRules(input({ 'auto-submitted': 'auto-generated' }, { folder: 'Enviados' })), { category: 'normal', rules: [] });
});

test('a dmarc policy of none stays normal with a note, and dkim without header.d is not a failure', () => {
  const none = applyMailRules(input({
    'authentication-results': 'mx.example; dmarc=fail (p=none) header.from=example.com',
  }, { from: 'bea@example.com' }));
  assert.equal(none.category, 'normal');
  assert.ok(none.rules.includes('dmarc-policy-none'));
  assert.ok(!none.rules.includes('from:verified'), 'a fail is no verified From');
  const pass = applyMailRules(input({ 'authentication-results': 'mx.example; dmarc=pass header.from=example.com' }, { from: 'bea@example.com' }));
  assert.ok(pass.rules.includes('from:verified'), 'an aligned pass is kept with the message');
  const dkim = applyMailRules(input({
    'authentication-results': 'mx.example; dkim=fail header.i=@example.com',
  }, { from: 'bea@example.com' }));
  assert.equal(dkim.category, 'normal', 'without header.d there is no From domain to fail');
});

test('quotes and nested comments cannot inject a resinfo into a trusted header', () => {
  const probes = [
    String.raw`mx.example; spf=fail (domain of "a) ; dkim=pass header.d=example.com (x"@evil.com)`,
    String.raw`mx.example; smtp.mailfrom="a\"; dkim=pass header.d=example.com; x=\""@evil.com`,
    'mx.example; smtp.helo=x;dkim=pass/header.d=example.com',
    'mx.example; dmarc=pass header.from=example.com (unclosed',
    'mx.example; dmarc=pass header.from="example.com',
  ];
  for (const header of probes) {
    const r = applyMailRules(input({ 'authentication-results': header }));
    assert.equal(r.category, 'auth', header);
    assert.equal(r.rules.includes('self'), false, header);
  }
});

test('several From addresses and a parsed group are both anomalies', () => {
  const several = applyMailRules(input({ from: 'x@evil.com, me@example.com' }, { from: 'x@evil.com', fromCount: 2 }));
  assert.equal(several.category, 'auth');
  const group = applyMailRules(input({ from: ['Equipo: ana@example.com, bea@example.com;'] }, { from: '', fromGroup: true }));
  assert.equal(group.category, 'auth');
});

test('a correction promotes lists, notices, replies, bounces, spam and normal, never auth or blocked', () => {
  const promote = (headers: Record<string, string | string[]>, from: string) =>
    applyMailRules(input(headers, { from, corrections: [{ value: from, important: true }] }));
  assert.equal(promote({ 'list-id': '<news.example>' }, 'bea@example.com').category, 'important');
  assert.equal(promote({}, 'no-reply@example.com').category, 'important');
  assert.equal(promote({ 'auto-submitted': 'auto-replied' }, 'bea@example.com').category, 'important');
  assert.equal(promote({}, 'no-reply@example.com').category, 'important');
  assert.equal(applyMailRules(input({}, { from: 'no-reply@example.com', settings: { serviceToModel: false }, corrections: [{ value: 'no-reply@example.com', important: true }] })).category, 'important', 'a service notice kept as a bulletin can be promoted');
  assert.equal(promote({ 'content-type': 'multipart/report' }, 'bea@example.com').category, 'important');
  assert.equal(promote({ 'x-spam-flag': 'YES' }, 'bea@example.com').category, 'important');
  const spam = input({ 'x-spam-flag': 'YES' }, {
    from: 'bea@example.com', corrections: [{ value: 'BEA@example.com', important: true }],
  });
  assert.equal(applyMailRules(spam).category, 'important', 'the address is compared case-insensitively');
  const normal = input({}, { from: 'bea@example.com', corrections: [{ value: 'bea@example.com', important: true }] });
  assert.equal(applyMailRules(normal).category, 'important');
  const auth = input({}, { corrections: [{ value: 'ana@example.com', important: true }] });
  assert.equal(applyMailRules(auth).category, 'auth', 'an unverified own sender is not rescued');
  const blocked = input({}, {
    corrections: [{ value: 'ana@example.com', important: true }],
    settings: { blockedSenders: [{ value: 'ana@example.com', kind: 'address' }] },
  });
  assert.equal(applyMailRules(blocked).category, 'blocked', 'a block is not rescued');
  const other = input({ 'auto-submitted': 'auto-generated' }, {
    from: 'bea@example.com', corrections: [{ value: 'carla@example.com', important: true }],
  });
  assert.equal(applyMailRules(other).category, 'notice', 'only the exact address is corrected');
  const idn = input({ 'auto-submitted': 'auto-generated' }, {
    from: 'bea@xn--bcher-kva.example',
    corrections: [{ value: 'bea@bücher.example', important: true }],
  });
  assert.equal(applyMailRules(idn).category, 'important', 'the correction domain goes through punycode');
});

test('the free rules need an aligned pass, a known sender and a thread they were part of', () => {
  const pass = (domain: string): string => `mx.example; dmarc=pass header.from=${domain}`;
  const thread = (key: string, people: { replied?: string[]; important?: string[] }): Map<string, { replied?: string[]; important?: string[] }> =>
    new Map([[key, people]]);

  const written = input({ 'authentication-results': pass('example.com') }, { from: 'bea@example.com', known: { written: ['bea@example.com'] } });
  assert.equal(applyMailRules(written).category, 'important');
  assert.equal(applyMailRules(written).reason, 'written');

  const list = input({ 'authentication-results': pass('example.com'), 'list-id': '<news.example>' }, {
    from: 'bea@example.com', known: { written: ['bea@example.com'] },
  });
  assert.equal(applyMailRules(list).category, 'important', 'a known sender beats the list rule');
  assert.equal(applyMailRules(list).reason, 'written');

  // B1: no aligned pass, no free promotion. The message keeps its own path.
  const cases: Array<{ label: string; headers: Record<string, string>; authservId?: string | null }> = [
    { label: 'the account has no authservId', headers: {}, authservId: null },
    { label: 'there is no Authentication-Results', headers: {} },
    { label: 'spf fails and nothing else decides', headers: { 'authentication-results': 'mx.example; spf=fail smtp.mailfrom=example.org' } },
    { label: 'dmarc fails with p=none', headers: { 'authentication-results': 'mx.example; dmarc=fail (p=none) header.from=example.org' } },
    { label: 'a dkim pass of another domain', headers: { 'authentication-results': 'mx.example; dkim=pass header.d=other.example' } },
  ];
  for (const one of cases) {
    const verdict = applyMailRules(input(one.headers, {
      from: 'bea@example.org', known: { written: ['bea@example.org'] },
      ...(one.authservId === null ? { authservId: null } : {}),
    }));
    assert.equal(verdict.category, 'normal', one.label);
    assert.equal(verdict.reason, undefined, one.label);
    assert.equal(verdict.rules.includes('known:unverified'), true, `${one.label}: the log says why`);
  }
  const failed = input({ 'authentication-results': 'mx.example; dmarc=fail (p=reject) header.from=example.org' }, {
    from: 'bea@example.org', known: { written: ['bea@example.org'] },
  });
  assert.equal(applyMailRules(failed).category, 'auth', 'an explicit aligned failure is still auth');

  // B2: only someone already in the thread inherits, and only with an aligned pass.
  const replied = input({ 'authentication-results': pass('example.com') }, {
    from: 'carla@example.com', threadKey: '<root@example.com>',
    known: { threads: thread('<root@example.com>', { replied: ['carla@example.com'] }) },
  });
  assert.equal(applyMailRules(replied).category, 'important');
  assert.equal(applyMailRules(replied).reason, 'thread-replied');
  const important = input({ 'authentication-results': pass('example.com') }, {
    from: 'carla@example.com', threadKey: '<root@example.com>',
    known: { threads: thread('<root@example.com>', { important: ['carla@example.com'] }) },
  });
  assert.equal(applyMailRules(important).category, 'important');
  assert.equal(applyMailRules(important).reason, 'thread-important');
  const third = input({ 'authentication-results': pass('other.example') }, {
    from: 'mallory@other.example', threadKey: '<root@example.com>',
    known: { threads: thread('<root@example.com>', { replied: ['carla@example.com'], important: ['carla@example.com'] }) },
  });
  assert.equal(applyMailRules(third).category, 'normal', 'citing the thread does not make a third party part of it');
  assert.equal(applyMailRules(third).reason, undefined);
  const quoted = input({ 'list-id': '<news.example>', 'authentication-results': pass('other.example') }, {
    from: 'mallory@other.example', threadKey: '<root@example.com>',
    known: { threads: thread('<root@example.com>', { replied: ['carla@example.com'] }) },
  });
  assert.equal(applyMailRules(quoted).category, 'list', 'a list that quotes the thread keeps its list category');

  const off = input({ 'authentication-results': pass('example.com') }, {
    from: 'bea@example.com', settings: { written: false },
    known: { written: ['bea@example.com'], threads: thread('<root@example.com>', { replied: ['bea@example.com'] }) },
  });
  assert.equal(applyMailRules(off).category, 'normal', 'the switch turns the free rules off');

  const down = input({ 'authentication-results': pass('example.com') }, {
    from: 'bea@example.com', known: { written: ['bea@example.com'] },
    corrections: [{ value: 'bea@example.com', important: false }],
  });
  assert.equal(applyMailRules(down).category, 'normal', 'a line of mine wins over the free rules');

  const spam = input({ 'x-spam-flag': 'YES', 'authentication-results': pass('example.com') }, {
    from: 'bea@example.com', known: { written: ['bea@example.com'] },
  });
  assert.equal(applyMailRules(spam).category, 'spam', 'the free rules do not rescue server spam');

  const auth = input({}, { known: { written: ['ana@example.com'], threads: thread('<root@example.com>', { replied: ['ana@example.com'] }) }, threadKey: '<root@example.com>' });
  assert.equal(applyMailRules(auth).category, 'auth', 'an unverified own sender is never rescued');
  const blocked = input({ 'authentication-results': pass('example.com') }, {
    from: 'bea@example.com', known: { written: ['bea@example.com'] },
    settings: { blockedSenders: [{ value: 'bea@example.com', kind: 'address' }] },
  });
  assert.equal(applyMailRules(blocked).category, 'blocked', 'a blocked sender is never rescued');

  // B3: a person did not write an automatic reply or a bounce, so these never promote.
  const auto = input({ 'authentication-results': pass('example.com'), 'auto-submitted': 'auto-replied' }, {
    from: 'bea@example.com', known: { written: ['bea@example.com'] },
  });
  assert.equal(applyMailRules(auto).category, 'reply');
  const bounce = input({ 'authentication-results': pass('example.com'), 'content-type': 'multipart/report' }, {
    from: 'bea@example.com', threadKey: '<root@example.com>',
    known: { written: ['bea@example.com'], threads: thread('<root@example.com>', { replied: ['bea@example.com'] }) },
  });
  assert.equal(applyMailRules(bounce).category, 'bounce');
});

test('real authentication headers from Gmail, Microsoft 365, Fastmail and OpenDMARC are understood', () => {
  const corpus = [
    {
      id: 'mx.google.com',
      header: 'mx.google.com; dkim=pass header.i=@gmail.com header.s=20230601 header.b=abc; spf=pass (google.com: domain of bea@gmail.com designates 1.2.3.4 as permitted sender) smtp.mailfrom=bea@gmail.com; dmarc=pass (p=REJECT sp=REJECT dis=NONE) header.from=gmail.com',
      from: 'bea@gmail.com',
    },
    {
      id: 'mx.microsoft.com',
      header: 'mx.microsoft.com; dkim=pass header.d=example.com header.s=selector1 header.b=def; spf=pass smtp.mailfrom=example.com; dmarc=pass (p=QUARANTINE sp=QUARANTINE) header.from=example.com',
      from: 'bea@example.com',
    },
    {
      id: 'mx1.messagingengine.com',
      header: 'mx1.messagingengine.com; dkim=pass header.d=fastmail.com header.s=mes1 header.b=ghi; spf=pass smtp.mailfrom=bea@fastmail.com; dmarc=pass header.from=fastmail.com',
      from: 'bea@fastmail.com',
    },
    {
      id: 'mail.example.com',
      header: 'mail.example.com; dmarc=pass (p=reject) header.from=example.com; spf=pass smtp.mailfrom=bea@example.com',
      from: 'bea@example.com',
    },
  ];
  for (const one of corpus) {
    const r = applyMailRules(input({ 'authentication-results': one.header }, { from: one.from, authservId: one.id }));
    assert.deepEqual(r.rules.filter((x) => x === 'auth'), [], one.header);
  }
  const list = applyMailRules(input({
    'authentication-results': 'mx.example; dkim=pass header.d=example.com; spf=fail smtp.mailfrom=other.example; dmarc=pass header.from=example.com',
    'list-id': '<list.example>',
  }, { from: 'bea@example.com' }));
  assert.equal(list.category, 'list');
  assert.deepEqual(list.rules.filter((x) => x === 'auth'), []);
  const dsn = applyMailRules(input({ 'content-type': 'multipart/report; report-type=delivery-status' }, { from: 'bea@example.com' }));
  assert.equal(dsn.category, 'bounce');
  const hostile = applyMailRules(input({ 'authentication-results': 'evil.example; dmarc=pass header.from=example.com' }));
  assert.equal(hostile.category, 'auth');
});
