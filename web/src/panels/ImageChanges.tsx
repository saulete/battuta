import { useEffect, useState } from 'preact/hooks';
import { t } from '../store.ts';
import { ApiError } from '../api.ts';
import { sizeLabel, type Loader } from './FileViews.tsx';
import { BannerBar, EmptyNotice, SegmentedControl } from '../design/primitives.tsx';

/**
 * «Cambios» in a picture (spec 6): the version of the last commit and the one on disk
 * now, side by side or overlaid with a slider. Both come as checked bytes (git/view and fs/view) and
 * are shown only from a blob: inside an <img>, an SVG too: never put in the page as markup.
 *
 * `status` is git's mark: M changed (both), A new (only now), D gone from disk (only before). A
 * changed one that git does not have after all (not-in-head) is shown as new; one whose two versions
 * are the same bytes says so, as text does.
 */
export type ImageStatus = 'M' | 'A' | 'D';
type Side = { url: string; size: number; bytes: Blob } | { failed: string } | 'none';
type Dims = { w: number; h: number };

const failedOf = (e: unknown) => (e instanceof ApiError ? e.message : '');

async function sameBytes(a: Blob, b: Blob): Promise<boolean> {
  if (a.size !== b.size) return false;
  const [x, y] = await Promise.all([a.arrayBuffer(), b.arrayBuffer()]);
  const u = new Uint8Array(x);
  const v = new Uint8Array(y);
  for (let i = 0; i < u.length; i++) if (u[i] !== v[i]) return false;
  return true;
}

export function ImageChanges({ name, status, version, loadBefore, loadAfter }: { name: string; status: ImageStatus; version: string; loadBefore: Loader; loadAfter: Loader }) {
  const tr = t.value;
  const [before, setBefore] = useState<Side | null>(null);
  const [after, setAfter] = useState<Side | null>(null);
  const [same, setSame] = useState(false);
  const [how, setHow] = useState<'side' | 'overlay'>('side');
  const [at, setAt] = useState(50);
  const [dims, setDims] = useState<{ before?: Dims; after?: Dims }>({});
  useEffect(() => {
    const ac = new AbortController();
    const made: string[] = [];
    setBefore(null); setAfter(null); setSame(false); setDims({});
    const load = async (want: boolean, loader: Loader, gone: string): Promise<Side> => {
      if (!want) return 'none';
      try {
        const bytes = await loader(ac.signal);
        // Gone meanwhile (another file opened): a URL made now would never be revoked.
        if (ac.signal.aborted) return 'none';
        const url = URL.createObjectURL(bytes);
        made.push(url);
        return { url, size: bytes.size, bytes };
      } catch (e) {
        // Not in git (a new picture) or not on disk (a deleted one): that side has nothing to show.
        if (e instanceof ApiError && e.status === 404 && e.message === gone) return 'none';
        return { failed: failedOf(e) };
      }
    };
    void Promise.all([load(status !== 'A', loadBefore, 'not-in-head'), load(status !== 'D', loadAfter, 'not-found')]).then(async ([b, a]) => {
      if (ac.signal.aborted) return;
      const equal = typeof b === 'object' && 'url' in b && typeof a === 'object' && 'url' in a && (await sameBytes(b.bytes, a.bytes));
      if (ac.signal.aborted) return;
      setSame(equal);
      setBefore(b);
      setAfter(a);
    });
    return () => { ac.abort(); for (const u of made) URL.revokeObjectURL(u); };
  }, [version, status]);
  if (!before || !after) return <p class="meta files-empty">{tr('files.loading')}</p>;
  if (same) return <EmptyNotice>{tr('files.noChanges')}</EmptyNotice>;
  const shown = (s: Side): s is { url: string; size: number; bytes: Blob } => typeof s === 'object' && 'url' in s;
  const seen = (which: 'before' | 'after') => (e: Event) => {
    const img = e.currentTarget as HTMLImageElement;
    setDims((d) => ({ ...d, [which]: { w: img.naturalWidth, h: img.naturalHeight } }));
  };
  // An SVG without its own width and height has none to say (0 × 0): only its size then.
  const facts = (s: { size: number }, d: Dims | undefined) => (d && d.w > 0 && d.h > 0 ? tr('files.imgFacts', { w: d.w, h: d.h, size: sizeLabel(s.size) }) : sizeLabel(s.size));
  const side = (which: 'before' | 'after', s: Side) => (
    <figure class={`imgcmp-side ${which}`}>
      <figcaption class="lbl">{tr(which === 'before' ? 'files.imgBefore' : 'files.imgNow')}</figcaption>
      <div class="imgcmp-frame">
        {shown(s) ? <img src={s.url} alt={`${name} · ${tr(which === 'before' ? 'files.imgBefore' : 'files.imgNow')}`} onLoad={seen(which)} />
          : <p class="meta">{s !== 'none' && s.failed === 'unavailable' ? tr('files.imgUnavailable') : tr('files.viewFailed', { detail: s === 'none' ? '' : s.failed })}</p>}
      </div>
      {shown(s) && <span class="meta tiny imgcmp-facts">{facts(s, dims[which])}</span>}
    </figure>
  );
  if (before === 'none' && after === 'none') return <BannerBar tone="red" role="alert">{tr('files.viewFailed', { detail: 'not-found' })}</BannerBar>;
  // Only one side: a new picture, or one gone from disk.
  if (before === 'none' || after === 'none') {
    const only = before === 'none' ? 'after' : 'before';
    return (
      <div class="imgcmp">
        <p class="meta imgcmp-note">{tr(only === 'after' ? 'files.imgAdded' : 'files.imgDeleted')}</p>
        <div class="imgcmp-sides one">{side(only, only === 'after' ? after : before)}</div>
      </div>
    );
  }
  // One of them could not be shown: both places, the failed one says why.
  if (!shown(before) || !shown(after)) return <div class="imgcmp"><div class="imgcmp-sides">{side('before', before)}{side('after', after)}</div></div>;
  return (
    <div class="imgcmp">
      <div class="imgcmp-bar">
        <SegmentedControl
          label={tr('files.imgHow')}
          value={how}
          onChange={setHow}
          options={[
            { value: 'side', label: tr('files.imgSide') },
            { value: 'overlay', label: tr('files.imgOverlay') },
          ]}
        />
      </div>
      {how === 'side' ? (
        <div class="imgcmp-sides">{side('before', before)}{side('after', after)}</div>
      ) : (
        <div class="imgcmp-overlay-wrap">
          <div class="imgcmp-frame imgcmp-overlay">
            <img class="imgcmp-under" src={before.url} alt={`${name} · ${tr('files.imgBefore')}`} onLoad={seen('before')} />
            {/* Now, from the slider's line to the right: before stays on the left, as side by side. */}
            <img class="imgcmp-over" src={after.url} alt={`${name} · ${tr('files.imgNow')}`} onLoad={seen('after')} style={{ clipPath: `inset(0 0 0 ${at}%)` }} />
            <span class="imgcmp-line" style={{ left: `${at}%` }} aria-hidden="true" />
            <span class="imgcmp-tag left" aria-hidden="true">{tr('files.imgBefore')}</span>
            <span class="imgcmp-tag right" aria-hidden="true">{tr('files.imgNow')}</span>
          </div>
          {/* The thumb is the line: as wide as the picture, so it sits right under it. */}
          <input class="imgcmp-range" type="range" min={0} max={100} step={1} value={at} aria-label={tr('files.imgSlider')} aria-valuetext={tr('files.imgSliderAt', { n: at })}
            onInput={(e) => setAt(Number((e.target as HTMLInputElement).value))} />
          <div class="imgcmp-facts-row meta tiny">
            <span>{facts(before, dims.before)}</span>
            <span>{facts(after, dims.after)}</span>
          </div>
        </div>
      )}
    </div>
  );
}
