import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { dom, stateOf } from './web-dom.ts';

/**
 * Downloads and media in the page (web/src/panels/FileViews.tsx): a blob address lives until the
 * download has started (a big file takes longer than a few seconds), and a read that ends after
 * the panel left creates nothing.
 */
const { appState } = await import('../web/src/store.ts');
appState.value = stateOf({ lang: 'es' });
const { saveAs, MediaView } = await import('../web/src/panels/FileViews.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

test('saveAs keeps the blob address alive for a download that takes a while', () => {
  mock.timers.enable({ apis: ['setTimeout'] });
  const revoked: string[] = [];
  const realCreate = URL.createObjectURL;
  const realRevoke = URL.revokeObjectURL;
  const realCreateElement = document.createElement.bind(document);
  let clicked = 0;
  const anchor = { href: '', download: '', click() { clicked += 1; } };
  URL.createObjectURL = (() => 'blob:x') as typeof URL.createObjectURL;
  URL.revokeObjectURL = ((u: string) => { revoked.push(u); }) as typeof URL.revokeObjectURL;
  (document as unknown as { createElement: (tag: string) => unknown }).createElement = (tag: string) => (tag === 'a' ? anchor : realCreateElement(tag));
  try {
    saveAs(new Blob(['x']), 'x.txt');
    assert.equal(clicked, 1);
    assert.deepEqual(revoked, []);
    mock.timers.tick(10_000);
    assert.deepEqual(revoked, [], 'ten seconds are not enough for a big download');
    mock.timers.tick(60_000);
    assert.deepEqual(revoked, ['blob:x'], 'it goes once the download has had time');
  } finally {
    URL.createObjectURL = realCreate;
    URL.revokeObjectURL = realRevoke;
    (document as unknown as { createElement: typeof document.createElement }).createElement = realCreateElement;
    mock.timers.reset();
  }
});

test('a media read that ends after the panel left makes no blob', async () => {
  const made: string[] = [];
  const realCreate = URL.createObjectURL;
  URL.createObjectURL = ((() => { made.push('blob:media'); return 'blob:media'; }) as unknown) as typeof URL.createObjectURL;
  let finish: (b: Blob) => void = () => {};
  const load = () => new Promise<Blob>((r) => { finish = r; });
  const box = document.createElement('div');
  document.body.append(box);
  try {
    await act(async () => { render(h(MediaView, { kind: 'image', name: 'x.png', version: '1', load }), box); });
    await act(async () => { render(null, box); });
    await act(async () => { finish(new Blob(['x'])); await Promise.resolve(); });
    assert.deepEqual(made, [], 'nothing is made for a panel that is gone');
  } finally {
    URL.createObjectURL = realCreate;
    box.remove();
  }
});
