import assert from 'node:assert/strict';
import test from 'node:test';
import { BodyTokens } from '../src/server/routes/mail.ts';
import { MAIL_BODY_POLICY, mailBodyHtml } from '../src/core/mail/body-html.ts';

test('the body keeps its words, tables and safe inline colour but loses app classes, ids, backgrounds and srcsets', () => {
  const html = '<p class="ds-backdrop" id="x" background="https://tracker.example/b.gif">Hola <b>Ana</b></p>'
    + '<table class="t" width="100%"><tr><td id="c" style="color:red">c</td></tr></table>'
    + '<img src="https://example.com/x.png" srcset="https://example.com/y.png 2x" alt="x">';
  const hidden = mailBodyHtml(html, false);
  assert.match(hidden, /<p>Hola <b>Ana<\/b><\/p>/);
  assert.match(hidden, /<table width="100%"><tbody><tr><td style="color:red">c<\/td>/);
  for (const bad of ['class=', 'id=', 'background=', 'srcset=', '<img', 'tracker.example']) assert.equal(hidden.includes(bad), false, bad);

  const shown = mailBodyHtml(html, true);
  assert.match(shown, /<img src="https:\/\/example\.com\/x\.png" alt="x" referrerpolicy="no-referrer">/);
  assert.equal(shown.includes('srcset='), false);
  assert.equal(shown.includes('class='), false);
});

test('a newsletter keeps its tables, colours, spacing, type and alignment without classes, ids or positions', () => {
  const html = '<table role="presentation" class="wrapper" id="news" width="600" cellpadding="0" cellspacing="0" border="0"'
    + ' style="width:100%;max-width:600px;margin:0 auto;border-collapse:collapse;background-color:#f4f4f4">'
    + '<tr><td class="hero" style="padding:24px 32px;background-color:#1d3557;color:#ffffff;'
    + 'font-family:\'Helvetica Neue\',Arial,sans-serif;font-size:24px;line-height:1.3;text-align:center">'
    + '<h1 style="margin:0;font-size:28px;font-weight:700;color:#ffffff">Novedades de marzo</h1></td></tr>'
    + '<tr><td style="margin:10px 0 0 20px;font-family:Arial,sans-serif;text-align:left">'
    + '<p style="margin:0 0 12px">Hola, Ana:</p>'
    + '<a href="https://example.com/news" style="color:#1d3557;text-decoration:underline">Leer más</a>'
    + '</td></tr></table>';
  const clean = mailBodyHtml(html, false);
  assert.match(clean, /<table width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;margin:0 auto;border-collapse:collapse;background-color:#f4f4f4">/);
  assert.match(clean, /<td style="padding:24px 32px;background-color:#1d3557;color:#ffffff;font-family:'Helvetica Neue',Arial,sans-serif;font-size:24px;line-height:1.3;text-align:center">/);
  assert.match(clean, /<h1 style="margin:0;font-size:28px;font-weight:700;color:#ffffff">Novedades de marzo<\/h1>/);
  assert.match(clean, /<p style="margin:0 0 12px">Hola, Ana:<\/p>/);
  assert.match(clean, /<a href="https:\/\/example\.com\/news" style="color:#1d3557;text-decoration:underline" target="_blank" rel="noopener noreferrer">Leer más<\/a>/);
  for (const bad of ['class=', 'id=', 'role=', '<script', 'position:', 'url(']) assert.equal(clean.includes(bad), false, bad);
});

test('inline styles keep only the safe properties and values: no URLs, positioning, expressions or CSS escapes', () => {
  const html = '<div style="color:#123456;position:fixed;inset:0;z-index:99;top:0;left:0;'
    + 'background:url(https://tracker.example/p.gif);background-image:url(https://tracker.example/q.gif);'
    + 'width:expression(alert(1));behavior:url(x);--overlay:1;filter:blur(2px);transform:translateX(9px);'
    + 'font-family:var(--font);color:rgb(34, 34, 34);margin:calc(10px + 2px)">x</div>'
    + '<p style="pos/**/ition:fixed;color:red">a</p>'
    + '<p style="color:\\72 ed;background:\\75 rl(https://tracker.example/r.gif)">b</p>'
    + '<p style="@import url(https://tracker.example/s.css);color:green">c</p>'
    + '<p style="position:fixed;inset:0;z-index:1">d</p>';
  for (const images of [false, true]) {
    const clean = mailBodyHtml(html, images);
    assert.match(clean, /<div style="color:#123456;color:rgb\(34, 34, 34\);margin:calc\(10px \+ 2px\)">x<\/div>/);
    assert.match(clean, /<p style="color:red">a<\/p>/);
    assert.match(clean, /<p>b<\/p>/, 'escaped CSS never reaches the frame');
    assert.match(clean, /<p style="color:green">c<\/p>/);
    assert.match(clean, /<p>d<\/p>/, 'a style with only forbidden declarations is dropped whole');
    for (const bad of ['position:', 'inset:', 'z-index:', 'top:', 'left:', 'url(', 'expression(', 'javascript:', 'behavior:', 'filter:', 'transform:', 'var(', '@import', 'tracker.example', '\\']) {
      assert.equal(clean.includes(bad), false, bad);
    }
  }
});

test('a crafted inline style is judged in linear time, and quoted values and colour functions still pass', () => {
  // A long run of plain characters before a value the check refuses used to backtrack exponentially:
  // twenty-four letters took seconds, and a received message could hang the server.
  const hostile = [
    `color:${'a'.repeat(380)} calc(rgb(1))`,
    `font-family:${'a,'.repeat(190)}'x' calc(rgb(1))`,
    `margin:${'1 '.repeat(190)}calc((1px))`,
    `font-family:${"'a' ".repeat(95)}'a"b'`,
  ];
  const html = hostile.map((s, i) => `<p style="${s.replaceAll('"', '&quot;')};color:red">${i}</p>`).join('');
  const started = performance.now();
  const clean = mailBodyHtml(html, false);
  assert.ok(performance.now() - started < 500, `took ${Math.round(performance.now() - started)} ms`);
  for (let i = 0; i < hostile.length; i++) assert.match(clean, new RegExp(`<p style="color:red">${i}</p>`), `value ${i} is dropped, the rest kept`);

  const kept = mailBodyHtml(`<p style="font-family:'Helvetica Neue',&quot;Segoe UI&quot;,Arial;color:rgb(1, 2, 3);margin:calc(10px + 2px) 0;font:12px 'a(b)'">x</p>`, false);
  assert.match(kept, /style="font-family:'Helvetica Neue',&quot;Segoe UI&quot;,Arial;color:rgb\(1, 2, 3\);margin:calc\(10px \+ 2px\) 0;font:12px 'a\(b\)'"/);
});

test('oversized CSS lengths and viewport units never reach the frame', () => {
  const html = '<div style="height:999999px;width:20001px;margin:30000px;padding:2vmin;font-size:12px;line-height:1.5;color:#123456">x</div>'
    + '<p style="height:20000px;width:80%">ok</p>'
    + '<p style="height:100vh">a</p><p style="width:50vw">b</p>'
    + '<p style="min-height:2vmax">c</p><p style="height:calc(100vh - 10px)">d</p>';
  const clean = mailBodyHtml(html, false);
  assert.match(clean, /<div style="font-size:12px;line-height:1.5;color:#123456">x<\/div>/);
  assert.match(clean, /<p style="height:20000px;width:80%">ok<\/p>/, 'twenty thousand pixels stays');
  for (const bad of ['999999', '20001', '30000', 'vmin', 'vmax', 'vh', 'vw']) assert.equal(clean.includes(bad), false, bad);
});

test('the body keeps only web and mail links, and removes scripts, frames, styles and foreign documents', () => {
  const html = '<a href="/relative">rel</a><a href="javascript:alert(1)">js</a><a href="data:text/html,x">data</a>'
    + '<a href="https://example.com/a?b=1">web</a><a href="mailto:ana@example.com">mail</a>'
    + '<script>alert(1)</script><style>p{color:red}</style><iframe src="https://example.com"></iframe>'
    + '<object data="x"></object><svg><image href="https://example.com/x.png"/></svg><math><mi>x</mi></math>'
    + '<meta http-equiv="refresh" content="0;url=https://example.com"><base href="https://example.com"><form action="https://example.com"><button>go</button></form>';
  const clean = mailBodyHtml(html, false);
  assert.equal(clean.includes('<a>rel</a>'), true, clean);
  assert.equal(clean.includes('<a>js</a>'), true);
  assert.equal(clean.includes('<a>data</a>'), true);
  assert.match(clean, /<a href="https:\/\/example\.com\/a\?b=1" target="_blank" rel="noopener noreferrer">web<\/a>/);
  assert.match(clean, /<a href="mailto:ana@example\.com" target="_blank" rel="noopener noreferrer">mail<\/a>/);
  for (const bad of ['<script', '<style', '<iframe', '<object', '<svg', '<math', '<meta', '<base', '<form', '<button', 'alert(1)', 'refresh']) {
    assert.equal(clean.includes(bad), false, bad);
  }
  assert.match(clean, /go/);
});

test('unsafe inline styles and CSS URLs never reach the frame, even with consent', () => {
  const html = '<p style="position:fixed;inset:0;background:url(https://tracker.example/p.gif)">x</p>'
    + '<a href="https://example.com" style="position:fixed;inset:0">cubrir</a>';
  for (const images of [false, true]) {
    const clean = mailBodyHtml(html, images);
    assert.equal(clean.includes('style='), false);
    assert.equal(clean.includes('position:'), false);
    assert.equal(clean.includes('tracker.example'), false);
    assert.equal(clean.includes('inset:'), false);
  }
});

test('remote images need consent and https; inline styles cannot fetch before it', () => {
  const html = '<img src="https://example.com/a.png"><img src="http://example.com/b.png">'
    + '<img src="data:image/png;base64,AAAA"><p style="background:url(https://tracker.example/p.gif)">x</p>'
    + '<p style="color:red">red</p>';
  const hidden = mailBodyHtml(html, false);
  assert.equal(hidden.includes('<img'), false);
  assert.equal(hidden.includes('tracker.example'), false, 'a style that could fetch is gone');
  assert.match(hidden, /<p style="color:red">red<\/p>/);

  const shown = mailBodyHtml(html, true);
  assert.match(shown, /<img src="https:\/\/example\.com\/a\.png" referrerpolicy="no-referrer">/);
  assert.equal(shown.includes('http://example.com/b.png'), false);
  assert.equal(shown.includes('data:image'), false);
  assert.equal((shown.match(/<img/g) ?? []).length, 1, 'only the https image survives');
  assert.equal(shown.includes('tracker.example'), false);
});

test('the body policy is its own: no remote images by default, https only with consent', () => {
  const off = MAIL_BODY_POLICY(false);
  assert.match(off, /^default-src 'none'; /);
  assert.match(off, /style-src 'unsafe-inline'/);
  assert.match(off, /img-src 'none'/);
  assert.match(off, /frame-ancestors 'self'/);
  assert.match(off, /media-src 'none'/);
  assert.equal(off.includes('font-src data:'), false);
  assert.match(MAIL_BODY_POLICY(true), /img-src https:/);
  assert.match(MAIL_BODY_POLICY(true), /media-src 'none'/);
  // Opened by its address, outside the page's frame, it is boxed as in the frame (MAIL_SANDBOX): no
  // script, no same origin, only its links in a new tab.
  for (const images of [false, true]) assert.match(MAIL_BODY_POLICY(images), /; sandbox allow-popups allow-popups-to-escape-sandbox(;|$)/);
});

test('a body ticket lasts 60 s and names its person, message and images', () => {
  let now = 1_000_000;
  const tokens = new BodyTokens({ secret: 's', person: 'p1', now: () => now });
  const token = tokens.issue('m1', false);
  assert.equal(tokens.valid(token, 'm1', false), true);
  assert.equal(tokens.valid(token, 'm2', false), false);
  assert.equal(tokens.valid(token, 'm1', true), false);
  now += 60_000;
  assert.equal(tokens.valid(token, 'm1', false), true, 'valid at the end of its minute');
  now += 1;
  assert.equal(tokens.valid(token, 'm1', false), false, 'expired after its minute');
});

test('a deeply nested body is bounded: no quadratic unwrap and no stack overflow', () => {
  const deep = '<x>'.repeat(25_000) + 'hola' + '</x>'.repeat(25_000);
  const begun = Date.now();
  const out = mailBodyHtml(deep, false);
  const ms = Date.now() - begun;
  assert.equal(out.includes('hola'), false, 'past the depth cap the subtree is dropped');
  assert.ok(ms < 5_000, `25 000 nested unknown tags took ${ms} ms`);

  const known = '<div>'.repeat(20_000) + 'hola' + '</div>'.repeat(20_000);
  const divs = mailBodyHtml(known, false);
  assert.equal(divs.includes('hola'), false);
});
