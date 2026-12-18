import { useEffect, useRef, useState } from 'preact/hooks';
import { t, connection, go, openInFiles, route } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { fileFailed } from '../fail-text.ts';
import { showToast } from '../toast.ts';
import { projects, generatedTick } from '../sessions.ts';
import { isOn } from '../modules.ts';
import { splitPath, shortDir } from '../file-paths.ts';
import { relativeTo } from '../format.ts';
import { saveAs, sizeLabel } from '../panels/FileViews.tsx';
import { FileIcon } from './FileIcon.tsx';
import { Lightbox } from './Lightbox.tsx';
import { deliverableOpened } from '../deliverables-turn.ts';
import { shownTick } from '../deliverables.ts';
import { openDeliverable } from '../open-deliverable.ts';
import { shownFileOf, shownTarget, inlinePicture, type NotKept, type ShownTarget } from '../../../src/shared/show-file.ts';
import type { ChatItem } from '../../../src/shared/chat.ts';
import type { CopyOpen, ShownCopy } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';

type Tool = Extract<ChatItem, { kind: 'tool' }>;
/** Ajustes › Papelera, where a copy deleted from Entregables can be brought back. */
const openTrash = () => { go('settings', 'trash'); };
/** For a card from an older transcript, without the tool's line: what the name says. */
const PICTURE = /\.(png|jpe?g|gif|webp|avif|bmp|ico|svg)$/i;
/**
 * How long a card waits before asking again for its copy when the server did not answer (Battuta
 * restarting after an update, a phone that slept, the network: no answer, or a 5xx). A 4xx is an
 * answer and is not asked again. After the last wait, a card that is its copy says so and offers
 * «Reintentar»; any card asks again when the page reconnects. Changed by the tests only.
 */
export const shownRetry = { delays: [1000, 3000, 10_000] };
const NOT_KEPT_TEXT: Record<NotKept, Key> = { secret: 'session.shownNotKeptSecret', 'too-big': 'session.shownNotKeptTooBig', failed: 'session.shownNotKeptFailed' };

/**
 * The copy a card holds: still asked (undefined), there, not in Entregables any more (null), deleted
 * and still in Battuta's trash, or not loaded (after every try, or refused).
 */
type Held = ShownCopy | null | undefined | 'failed' | 'trash';
/** No answer, or the server's own failure (5xx): worth asking again. */
const retryable = (e: unknown) => !(e instanceof ApiError) || e.status >= 500;

/**
 * A file a session showed with Battuta's `show_file` (or `export_file`): a picture drawn in the card;
 * any other file, its name, folder and size. Its caption, «Descargar» and «Abrir».
 *
 * A card whose answer names the copy Battuta kept (`copy:`) is that copy: it reads, opens and
 * downloads only the copy, in the viewer of Entregables, whatever happens to the original afterwards (a
 * temporary folder cleaned, a worktree removed, a session now in another folder). A question that gets
 * no answer is asked again; one that fails after the copy is known never takes it away. When Entregables
 * no longer has it, the card says so, and when it is in Battuta's trash it says that too, with the way
 * there: it never opens the original instead.
 *
 * A card without a copy (a secret, over 50 MB, a copy that failed, Entregables off) says why when its
 * answer does, and reads the original where it was shown (`where:`, else as spelt), through the Files
 * panel of the session or of its own project, never another, so the viewer's checks apply again
 * (spec 6). An older card without the copy line asks for a copy by its session, path and size, and asks
 * again after a failure (a reconnection, a notice), so it does not stay on the original for good.
 */
export function ShownFileCard({ item, cwd, projectPath, sessionId }: { item: Tool; cwd: string; projectPath: string; sessionId: string }) {
  const tr = t.value;
  const f = shownFileOf(item)!;
  const old = f.target ? null : shownTarget(f.path, cwd, projectPath);
  const target: (Omit<ShownTarget, 'size'> & { size: number | null }) | null = f.target
    ?? (old && { ...old, kind: PICTURE.test(old.path) ? 'image' : /\.pdf$/i.test(old.path) ? 'pdf' : 'file', size: null });
  // Where the session showed it, whole: as the answer says, else from the folders as they are now.
  const abs = f.where ?? (target ? `${target.scope === 'session' ? cwd : projectPath}/${target.path}` : null);
  // The original, through the panel that holds it now: the session's folder, else its own project's, never another.
  const inCwd = abs ? relativeTo(cwd, abs) : null;
  const inProject = abs && inCwd === abs ? relativeTo(projectPath, abs) : null;
  const project = inProject !== null && inProject !== abs ? projects.value.find((p) => p.exists && p.path === projectPath) : undefined;
  const panel: { kind: 'session' | 'project' | 'outside'; id: string; path: string } | null = !abs ? null
    : inCwd !== abs ? { kind: route.value === 'outside' ? 'outside' : 'session', id: sessionId, path: inCwd! }
    : project ? { kind: 'project', id: project.id, path: inProject! } : null;
  // Asked only where a copy can be: a session of Battuta, with Entregables on, and a copy kept or maybe kept.
  const asks = !!abs && route.value !== 'outside' && isOn('deliverables') && !f.notKept;
  // A card from a call that wraps Battuta's tool (OpenCode's code mode): text with the shape of an
  // answer could be anything the call printed, so it opens only a copy this session really kept,
  // never an original.
  const onlyCopy = !!f.wrapped;
  // The answer names its copy (or the card can open nothing else): that copy, and only it (with
  // Entregables off, a card without a copy, or, from a wrapping call, one that opens nothing).
  const pinned = (!!f.copyId || onlyCopy) && asks;
  const [copy, setCopy] = useState<Held>(asks ? undefined : null);
  const [ask, setAsk] = useState(0);
  const known = useRef<ShownCopy | null>(null);
  // The last question got no answer: asked again at the next chance (a reconnection, a notice).
  const erred = useRef(false);
  useEffect(() => {
    if (!asks || !abs) { setCopy(null); return; }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const first = !known.current;
    const tryOnce = (n: number) => {
      void api.shownDeliverable({ sessionId, path: abs, ...(f.copyId ? { id: f.copyId } : {}), ...(f.target ? { size: f.target.size } : {}) }).then((r) => {
        if (!live) return;
        erred.current = false;
        // Once known, a copy stays: a later answer only brings news about it (a newer version).
        if (r.copy) { known.current = r.copy; setCopy(r.copy); } else if (first) setCopy(r.inTrash && pinned ? 'trash' : null);
      }, (e: unknown) => {
        if (!live || !first) return;
        const wait = retryable(e) ? shownRetry.delays[n] : undefined;
        if (wait !== undefined) { timer = setTimeout(() => tryOnce(n + 1), wait); return; }
        erred.current = retryable(e);
        // A card that is its copy says it could not load it; an older one reads the original meanwhile.
        setCopy(pinned ? 'failed' : null);
      });
    };
    tryOnce(0);
    return () => { live = false; if (timer) clearTimeout(timer); };
  }, [sessionId, abs, f.copyId, asks, ask]);
  // Back online after a failure (a restart, a phone that slept): asked again.
  const online = connection.value.kind === 'open';
  useEffect(() => { if (online && !known.current && (erred.current || copy === 'failed')) setAsk((n) => n + 1); }, [online]);
  // Asked again, only while nothing newer is known, when a newer version can have appeared: a
  // notice of Entregables (a version kept), or files its own session wrote (the original changed).
  // Not on every refresh of the tray (other sessions' files, routines, names): a long chat has many cards.
  const tick = `${shownTick.value}:${generatedTick.value[sessionId] ?? 0}`;
  const seenTick = useRef(tick);
  useEffect(() => {
    if (tick === seenTick.current) return;
    seenTick.current = tick;
    if ((copy && typeof copy === 'object' && copy.newer === null) || (!known.current && erred.current)) setAsk((n) => n + 1);
  }, [tick]);
  const kept = copy && typeof copy === 'object' ? copy : null;
  // What is read: the copy; without one, and only for a card that is not its copy, the original.
  const src: { kind: string; id: string; path: string } | null = kept ? { kind: 'deliverable', id: kept.open.id, path: kept.open.path }
    : copy === null && !pinned && !onlyCopy && panel ? { kind: panel.kind, id: panel.id, path: panel.path } : null;
  const [url, setUrl] = useState<string | null>(null);
  const [size, setSize] = useState<number | null>(target?.size ?? null);
  useEffect(() => { if (kept) setSize(kept.size); }, [kept?.size]);
  const [gone, setGone] = useState(false);
  const [plain, setPlain] = useState(false);
  // Another source (the copy came): what the last one said about itself no longer holds.
  useEffect(() => { setGone(false); setPlain(false); }, [src?.kind, src?.id, src?.path]);
  // Seen in large over everything: the picture already read, no second read.
  const [big, setBig] = useState(false);
  const inline = !!target && size !== null && inlinePicture(target.kind, size) && !plain;
  // The picture, only when it is one and not too big.
  useEffect(() => {
    if (!src || !inline) return;
    const ac = new AbortController();
    let made: string | null = null;
    void api.panel.view(src.kind, src.id, src.path, ac.signal).then((blob) => {
      if (ac.signal.aborted) return;
      // Bytes that are not a picture after all: a file card.
      if (!blob.type.startsWith('image/')) { setPlain(true); return; }
      made = URL.createObjectURL(blob);
      setUrl(made);
    }, (e: unknown) => { if (!ac.signal.aborted) { if (e instanceof ApiError && e.status === 404) setGone(true); else setPlain(true); } });
    return () => { ac.abort(); if (made) URL.revokeObjectURL(made); };
  }, [src?.kind, src?.id, src?.path, inline]);
  // A file card of the original says how big it is now (and finds out it is gone); a copy's size is known.
  useEffect(() => {
    if (!src || inline || kept) return;
    const ac = new AbortController();
    void api.panel.meta(src.kind, src.id, src.path).then((m) => { if (!ac.signal.aborted) setSize(m.size); }, (e: unknown) => { if (!ac.signal.aborted && e instanceof ApiError && e.status === 404) setGone(true); });
    return () => ac.abort();
  }, [src?.kind, src?.id, src?.path, inline]);
  const { dir, name } = splitPath(target?.path ?? f.path.split(/[\\/]/).pop() ?? f.path);
  // Opened, downloaded or enlarged here is seen: the copy's row, or the session and where it showed it.
  const seen = () => {
    if (kept) deliverableOpened({ ids: [kept.id] });
    else if (abs) deliverableOpened({ sessionId, path: abs });
  };
  /** The original, in its Ficheros. */
  const openOriginal = () => {
    if (!panel) return;
    if (panel.kind === 'project') openInFiles('project', panel.id, { path: panel.path });
    else openInFiles(panel.kind === 'outside' ? 'outside' : 'session', sessionId, { path: panel.path });
  };
  /** A kept copy, in its session's Entregables tab. */
  const viewCopy = (c: { id: string; open: CopyOpen; downloadName: string }, projectOf: string) =>
    openDeliverable({
      ...c, projectPath: projectOf, sessionId, name: c.downloadName, rel: c.downloadName, exists: !kept?.originalGone,
      original: panel?.kind === 'session' || panel?.kind === 'project' ? { kind: panel.kind, id: panel.id, path: panel.path } : null,
    }, { chat: sessionId });
  const open = () => {
    if (!src) return;
    seen();
    if (kept) viewCopy(kept, kept.projectPath);
    else openOriginal();
  };
  // «Hay una versión más nueva»: the later copy in its session, or the original changed in its Ficheros.
  const newer = kept?.newer === 'copy' && kept.latest ? () => { const l = kept.latest!; deliverableOpened({ ids: [l.id] }); viewCopy(l, kept.projectPath); }
    : kept?.newer === 'original' && !kept.originalGone && panel ? openOriginal : null;
  // «Descargar»: the bytes the viewer already serves, saved with the name the session gave it, one
  // step from the chat instead of opening the file first.
  const download = async () => {
    if (!src) return;
    try { saveAs(await api.panel.download(src.kind, src.id, src.path), kept ? kept.downloadName : name || 'file'); seen(); }
    catch (e: unknown) {
      if (!kept && e instanceof ApiError && e.status === 404) { setGone(true); return; }
      // Too big (413), forbidden or a network error: say why, or the click looks dead.
      showToast(fileFailed(e));
    }
  };
  // A card that is its copy: the copy gone from Entregables, or not loaded after every try.
  const lost = pinned ? (copy === null ? tr('session.shownCopyMissing') : copy === 'trash' ? tr('session.shownCopyInTrash') : copy === 'failed' ? tr('session.shownCopyFailed') : null) : null;
  // Without a copy: gone from the folder, or in a folder this page has no panel for (a project not in Battuta's list).
  const problem = lost ?? (pinned || kept || copy === undefined ? null : onlyCopy ? (f.notKept ? null : tr('session.shownUnreachable')) : gone ? tr('session.shownGone') : !panel ? tr('session.shownUnreachable') : null);
  const facts = [target?.kind === 'pdf' ? 'PDF' : '', size !== null && !url ? sizeLabel(size) : ''].filter(Boolean);
  return (
    <div class={`panel shown-card${url ? ' has-picture' : ''}`}>
      {url && !problem && (
        <button type="button" class="shown-picture" title={tr('lightbox.open')} onClick={() => { setBig(true); seen(); }}>
          <img src={url} alt={f.caption || name} />
        </button>
      )}
      {big && url && !problem && <Lightbox src={url} alt={f.caption || name} onClose={() => setBig(false)} onOpen={() => { setBig(false); open(); }} />}
      <div class="shown-foot">
        {(!url || problem) && <FileIcon name={target?.path ?? f.path} image={target?.kind === 'image'} size={16} class="shown-icon" />}
        <div class="shown-text">
          {f.caption && <span class="shown-caption">{f.caption}</span>}
          {/* «Sustituye a»: the earlier document went to «Superados» in Entregables. */}
          {f.replaces && <span class="meta shown-replaces" title={f.replaces}>{tr('session.shownReplaces', { name: f.replaces.split(/[\\/]/).filter(Boolean).pop() ?? f.replaces })}</span>}
          <span class="meta mono shown-name" title={target?.path ?? f.path}>
            {dir && <span class="shown-dir">{shortDir(dir)}</span>}{name}
            {problem && !lost ? ` · ${problem}` : facts.map((x) => ` · ${x}`).join('')}
          </span>
          {lost && <span class="meta shown-problem" role="status">{lost}</span>}
          {kept?.originalGone && <span class="meta shown-copy-note">{tr('deliverables.originalGone')}</span>}
          {f.notKept && <span class="meta shown-copy-note">{tr(NOT_KEPT_TEXT[f.notKept])}</span>}
          {kept?.newer && (
            <span class="meta shown-newer">
              <span>{tr('session.shownNewer')}</span>
              {newer && <Button variant="link" type="button" onClick={newer}>{tr('session.shownSeeNewer')}</Button>}
            </span>
          )}
        </div>
        {copy === 'failed' && <Button size="sm" type="button" onClick={() => { setCopy(undefined); setAsk((n) => n + 1); }}>{tr('session.shownRetry')}</Button>}
        {copy === 'trash' && <Button size="sm" type="button" onClick={openTrash}>{tr('session.shownSeeTrash')}</Button>}
        {!problem && src && <Button variant="link" type="button" onClick={() => void download()}>{tr('files.download')}</Button>}
        {!problem && src && <Button size="sm" type="button" onClick={open}>{tr('session.shownOpen')}</Button>}
      </div>
    </div>
  );
}
