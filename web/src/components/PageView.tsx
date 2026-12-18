import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import { appState, t } from '../store.ts';
import { api, ApiError } from '../api.ts';
import { deliverablesTick } from '../deliverables.ts';
import { saveAs } from '../panels/FileViews.tsx';
import { showToast } from '../toast.ts';
import { BannerBar, Button } from '../design/primitives.tsx';
import { appOfTemplate } from '../../../src/shared/pages/templates/index.ts';
import { appName, appShown } from '../app-kit/shown.ts';
import { appCall } from '../app-kit/guard.tsx';
import { callsOut, sourcesOf } from '../../../src/shared/pages/sources/index.ts';
import { pageFileName, singleFile, type PageLook } from '../../../src/shared/pages/single-file.ts';
import type { PageFile } from '../../../src/shared/pages/types.ts';
import type { DeliverableRow } from '../../../src/shared/api.ts';

/**
 * A page in the reader (spec 6, «Páginas»): Battuta's page reads the deliverable it already may read
 * and hands it to the closed box (`/page-frame`, sandboxed without `allow-same-origin`, so it can
 * reach nothing of Battuta's), with the skin, theme and language of whoever looks. The newest version
 * is brought up to date first when a source changed or is older than its `max_age`; a page with a
 * source that calls out offers «Poner al día ahora». «Descargar en un fichero» (the reader's
 * download icon, given through `onDownload` once the page is read) is the box's own document with the
 * page written into it, named by its title.
 */

/** Scripts only; links to https open apart (`allow-popups-to-escape-sandbox`). Never the same origin. */
export const PAGE_BOX_SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox';

/** The look of Battuta's page now: what the box draws with. */
function lookNow(): PageLook {
  const html = document.documentElement;
  const theme = html.dataset.theme === 'dark' || html.dataset.theme === 'light' ? html.dataset.theme : 'system';
  return { skin: html.dataset.skin || 'warm', theme, lang: appState.value?.lang ?? (html.lang || 'es') };
}

/**
 * `inItsApp`: drawn by the app its template belongs to (Paneles' panels in Paneles). Anywhere else, a
 * page of an app that lists its pages (`AppPage.pages`) says it is there too, with the way to it: a
 * panel opened from the chat or Entregables is never only there.
 */
export function PageView({ row, open, newest, onDownload, inItsApp = false }: { row: DeliverableRow; open: { kind: string; id: string; path: string }; newest: boolean; onDownload?: (run: (() => Promise<void>) | null) => void; inItsApp?: boolean }): VNode {
  const tr = t.value;
  const frame = useRef<HTMLIFrameElement>(null);
  const [page, setPage] = useState<PageFile | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [gone, setGone] = useState(false);
  const [problems, setProblems] = useState<Record<string, { error: string }>>({});
  const [refreshed, setRefreshed] = useState(false);
  const [busy, setBusy] = useState(false);
  const shown = useRef(false);

  // The newest version first brought up to date: a changed sheet makes a new version, which the
  // reader then opens (the list is read again).
  useEffect(() => {
    if (!newest || refreshed) return;
    let live = true;
    void api.refreshPage(row.id).then((r) => {
      if (!live) return;
      setRefreshed(true);
      if (r.state === 'refreshed') deliverablesTick.value++;
      if (r.state === 'source-gone') setGone(true);
      if (r.problems) setProblems(r.problems);
    }, () => { if (live) setRefreshed(true); });
    return () => { live = false; };
  }, [row.id, newest]);

  useEffect(() => {
    const ac = new AbortController();
    setPage(null);
    setFailed(null);
    void api.panel.download(open.kind, open.id, open.path, ac.signal)
      .then((b) => b.text())
      .then((text) => { if (!ac.signal.aborted) setPage(JSON.parse(text) as PageFile); })
      .catch((e: unknown) => { if (!ac.signal.aborted) setFailed(e instanceof ApiError ? e.message : tr('pages.view.notPage')); });
    return () => ac.abort();
  }, [open.kind, open.id, open.path]);

  // The box says it is ready; only then, and only to it, the page goes. The look follows Battuta's.
  useEffect(() => {
    if (!page) return;
    const box = () => frame.current?.contentWindow ?? null;
    const onMessage = (e: MessageEvent) => {
      if (!box() || e.source !== box() || (e.data as { battutaPage?: string })?.battutaPage !== 'ready') return;
      box()!.postMessage({ battutaPage: 'show', page, look: lookNow(), problems }, '*');
    };
    window.addEventListener('message', onMessage);
    const watch = new MutationObserver(() => box()?.postMessage({ battutaPage: 'look', look: lookNow() }, '*'));
    watch.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-skin', 'lang'] });
    return () => { window.removeEventListener('message', onMessage); watch.disconnect(); };
  }, [page]);

  // A source that could not be brought up to date is said in its own tab, inside the box; and no
  // longer, once it can.
  useEffect(() => {
    if (!shown.current && !Object.keys(problems).length) return;
    shown.current = true;
    frame.current?.contentWindow?.postMessage({ battutaPage: 'problems', problems }, '*');
  }, [problems]);

  // «Poner al día ahora»: every source that calls out asked now, whatever its age.
  const refreshNow = async () => {
    setBusy(true);
    try {
      const r = await api.refreshPage(row.id, true);
      setProblems(r.problems ?? {});
      if (r.state === 'refreshed') deliverablesTick.value++;
      showToast(tr(r.state === 'refreshed' ? 'pages.view.refreshedNow' : 'pages.view.upToDate'));
    } catch (e) {
      showToast(tr('pages.view.refreshFailed', { detail: e instanceof ApiError ? e.message : '' }));
    } finally {
      setBusy(false);
    }
  };

  const download = async () => {
    if (!page) return;
    try {
      const res = await fetch('/page-frame', { credentials: 'omit' });
      if (!res.ok) throw new Error(String(res.status));
      const html = singleFile(await res.text(), page, lookNow());
      saveAs(new Blob([html], { type: 'text/html' }), pageFileName(page.recipe?.title, open.path));
    } catch (e) {
      showToast(tr('pages.view.downloadFailed', { detail: e instanceof Error ? e.message : '' }));
    }
  };

  // The reader's download icon gives this file once the page is read.
  useEffect(() => {
    onDownload?.(page ? download : null);
    return () => onDownload?.(null);
  }, [page]);

  if (failed !== null) return <BannerBar tone="red" role="alert">{failed || tr('pages.view.notPage')}</BannerBar>;
  const source = page?.data?.sheet?.source.file;
  const ofApp = !inItsApp && page ? appShown(appOfTemplate(page.recipe?.template) ?? '') : undefined;
  const lists = ofApp?.pages ? { name: appName(ofApp), open: ofApp.pages.open } : null;
  const callsOutNow = newest && !!page && sourcesOf(page.recipe).some(callsOut);
  return (
    <div class="bt-page-view">
      {gone && source ? (
        <div class="bt-page-bar">
          <BannerBar tone="amber" icon="alert">{tr('pages.view.sourceGone', { file: source.split('/').pop()! })}</BannerBar>
        </div>
      ) : null}
      {lists || callsOutNow ? (
        <div class="bt-page-bar bt-page-bar--app">
          {lists ? <span class="ds-meta">{tr('pages.view.inApp', { name: lists.name })}</span> : null}
          {lists ? <Button variant="link" type="button" onClick={() => appCall(ofApp!.id, 'pages', () => lists.open(row.id), undefined)}>{tr('pages.view.openInApp', { name: lists.name })}</Button> : null}
          {callsOutNow ? <Button size="sm" type="button" disabled={busy} onClick={() => void refreshNow()}>{tr(busy ? 'pages.view.refreshing' : 'pages.view.refreshNow')}</Button> : null}
        </div>
      ) : null}
      {page ? (
        <iframe
          ref={frame}
          class="bt-page-frame"
          src="/page-frame"
          sandbox={PAGE_BOX_SANDBOX}
          referrerpolicy="no-referrer"
          title={tr('pages.view.frameTitle', { title: page.recipe?.title ?? '' })}
        />
      ) : <p class="ds-meta">{tr('pages.engine.loading')}</p>}
    </div>
  );
}
