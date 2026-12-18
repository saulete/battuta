import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { LanguagePicker } from '../../components/LanguagePicker.tsx';
import { appState, t } from '../../store.ts';
import { Button, Checkbox, Page, Sheet } from '../../design/primitives.tsx';
import { loadModelSettings } from '../../models.ts';
import { loadProjects } from '../../sessions.ts';
import { megabytes, useTryOpencode } from '../../components/TryOpencode.tsx';
import { RestoreSpace, startSpace } from '../FirstTime.tsx';
import { AccountPanel, KeyPanel, ReadyLine, TryPanel, WayChoices, engineMissing, keyServices, type KeyForm, type Way } from './assistant.tsx';
import { begin, checkAgain, keepOrder, saveAnthropicKey, saveProviderKey, saveProviderModel, useEnvKey, type Outcome } from './actions.ts';
import { isOn } from '../../modules.ts';
import type { ProjectView } from '../../../../src/shared/api.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';

/**
 * The first time with Battuta, one screen for a new install: the language, the assistant (the one
 * ready, or three ways to get one), the demo project's box and «Empezar», which says what it will do.
 * Mi Espacio is made on arrival, as before, and is said nowhere here. «Ahora no» goes in without an
 * assistant. On a server, the profile question comes after it (app.tsx).
 */
export function FirstRun() {
  const tr = t.value;
  const s = appState.value;
  const st = s?.startup ?? null;
  const ready = !!s && s.blocked === false;
  // «Descargar y empezar» kept on the server: a reload in the middle comes back to the download.
  const order = s?.firstTime?.order ?? null;
  const [changing, setChanging] = useState(false);
  const [way, setWay] = useState<Way | null>(order ? 'try' : null);
  const [demo, setDemo] = useState(order?.demo ?? true);
  const [form, setForm] = useState<KeyForm>({ service: 'anthropic', key: '', model: '', needsModel: null });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [removed, setRemoved] = useState<ProjectView | null>(null);
  const [spaceError, setSpaceError] = useState<Key | null>(null);
  const noteId = useId();
  const lineId = useId();
  const going = useRef(false);
  /** An order kept on the server (by this page, or found after a reload): every change of the screen goes to it. */
  const kept = useRef(!!order);
  /** The last change asked for: an older answer never puts back what a later one decided. */
  const keptSeq = useRef(0);
  const keep = async (demoNow: boolean | null): Promise<boolean> => {
    const seq = ++keptSeq.current;
    const was = kept.current;
    // The drop stops being kept as soon as it goes out, so a click on the box that lands while it is
    // on its way does not keep a new order that nothing will start; one that fails keeps it.
    if (demoNow === null) kept.current = false;
    const ok = await keepOrder(demoNow);
    if (seq === keptSeq.current) kept.current = ok ? demoNow !== null : was;
    return ok;
  };
  // «Empezar» after the download, once OpenCode and its free models are on, with them.
  const x = useTryOpencode(() => void start(true));
  // After a reload with the order kept, the download is this screen's too: its failure is said here.
  const failed = x.failed || (!!order && x.v?.program?.state === 'failed');

  // Mi Espacio is made on arrival, without asking; a reload finds the same one.
  const makeSpace = async () => {
    setSpaceError(null);
    const r = await startSpace();
    if ('project' in r) await loadProjects().catch(() => {});
    else if ('removed' in r) setRemoved(r.removed);
    else setSpaceError(r.error);
  };
  useEffect(() => { void makeSpace(); void loadModelSettings().catch(() => {}); }, []);
  // Back after a reload with the order kept: once OpenCode is ready, «Empezar» (the server runs it
  // too; whichever comes first, the other gets the same answer).
  useEffect(() => { if (order && !x.asked && x.tried) void start(true); }, [x.tried]);
  // A download that failed, or could not start or stop, takes the order with it (the server drops
  // it too): nothing starts later against what the screen says.
  useEffect(() => { if ((failed || x.error) && kept.current) void keep(null); }, [failed, x.error]);

  if (!s || !st) return null;
  const choosing = !ready || changing;
  const ways: Way[] = ['key', 'account', ...(s.opencode?.canTry ? ['try' as const] : [])];
  const chosen = choosing && way && ways.includes(way) ? way : null;

  /**
   * Everything the screen asked, answered; the page then lands (after the profile, on a server).
   * `tried`: after «Probar gratis», whose assistant starts the minutes, never another one ready.
   */
  async function start(tried = false): Promise<void> {
    if (going.current) return;
    going.current = true;
    setBusy(true);
    setNote(null);
    const r = await begin(demo, tried);
    going.current = false;
    setBusy(false);
    if (!r.ok) setNote(tr(r.why));
  }
  /** The chosen way made ready first; then «Empezar». */
  const run = async (step: () => Promise<Outcome>) => {
    setBusy(true);
    setNote(null);
    const r = await step();
    setBusy(false);
    if (r.ok) { await start(); return; }
    if ('model' in r) { setForm((f) => ({ ...f, needsModel: r.model })); setNote(tr('startup.guide.modelNeeded')); return; }
    setNote(r.why);
  };
  const onPrimary = () => {
    if (!chosen) return void start();
    // Downloaded and on already (an «Empezar» after it that failed): only «Empezar» again.
    // The download is long: «Empezar» is kept on the server first, so a reload or a restart keeps it.
    if (chosen === 'try') return void (x.done ? start(true) : keep(demo).then(() => x.go()));
    if (chosen === 'account' || engineMissing(st)) return void run(() => checkAgain(engineMissing(st) ? 'firstRun.claudeNotYet' : 'firstRun.accountNotYet'));
    if (st.secretsEnvOnly) return void run(useEnvKey);
    if (form.needsModel) return void run(() => saveProviderModel(form.needsModel!, form.model));
    const preset = keyServices().find((p) => p.id === form.service);
    return void run(() => (preset ? saveProviderKey(preset, form.key) : saveAnthropicKey(form.key)));
  };

  const downloading = chosen === 'try' && x.downloading;
  const primary: Key | null = !chosen ? (ready ? 'firstRun.start' : null)
    : chosen === 'try' ? (x.ready ? 'firstRun.start' : 'firstRun.startDownload') : 'firstRun.startCheck';
  // What «Empezar» sends, said under it: it is the confirmation (nothing is sent before it), and a
  // paid key is named, since the minutes spend from it.
  const paid = chosen === 'key' || (!chosen && (st.claudeAuth === 'key' || !!st.provider));
  const does = !demo ? tr('firstRun.doesSpace') : !isOn('recipes') ? tr('firstRun.doesDemo')
    : `${tr('firstRun.doesMinutes')}${paid ? ` ${tr('firstRun.spends')}` : ''}`;
  const line = chosen === 'try' && !x.ready && x.v?.sizes ? `${tr('firstRun.downloadOnce', { size: megabytes(x.v.sizes.download) })} ${does}` : does;
  // «Cancelar» drops the kept order with the download; it is this screen's also after a reload.
  const tryX = { ...x, asked: x.asked || !!order, failed, stop: async () => { await keep(null); await x.stop(); } };

  return (
    <main class="bt-gate-page first-time first-run">
      <Page width="narrow" title={tr('firstRun.title')} actions={<LanguagePicker id="first-time-language" />}>
        <div class="first-time-body">
          <p class="first-time-welcome">{tr('firstRun.intro')}</p>
          {removed && <RestoreSpace project={removed} onDone={() => { setRemoved(null); return loadProjects().catch(() => {}); }} />}
          {spaceError && (
            <p class="error" role="alert">
              {tr(spaceError, { folder: s.firstTime?.parent ?? '' })}{' '}
              <Button variant="link" type="button" onClick={() => void makeSpace()}>{tr('firstTime.retry')}</Button>
            </p>
          )}
          <Sheet>
            <section class="first-run-assistant" aria-labelledby="first-run-assistant-title">
              <h2 class="first-run-label" id="first-run-assistant-title">{tr(choosing ? 'firstRun.chooseLabel' : 'firstRun.assistantLabel')}</h2>
              {/* «Cambiar» goes, so the keyboard's focus goes to the first way, as the arrow keys move it. */}
              {!choosing && <ReadyLine onChange={() => { setChanging(true); requestAnimationFrame(() => document.querySelector<HTMLElement>('.first-run-ways .prepare-choice')?.focus()); }} />}
              {choosing && <WayChoices ways={ways} chosen={chosen} onChoose={(w) => { setWay(w); setNote(null); if (w !== 'try' && kept.current) void keep(null); }} disabled={busy || downloading} />}
              {chosen === 'account' && <AccountPanel st={st} />}
              {chosen === 'key' && <KeyPanel st={st} form={form} onForm={(f) => { setForm((now) => ({ ...now, ...f })); setNote(null); }} disabled={busy} />}
              {chosen === 'try' && <TryPanel x={tryX} noteId={noteId} />}
              {downloading && <p class="meta">{tr(demo && isOn('recipes') ? 'firstRun.keepsGoingMinutes' : 'firstRun.keepsGoing')}</p>}
              {note && <p class="meta prepare-test bad" role="alert">{note}</p>}
              {chosen === 'try' && x.error && <p class="meta prepare-test bad" role="alert">{tr('startup.guide.error')}</p>}
            </section>
          </Sheet>
          <Sheet>
            <label class="first-run-demo">
              {/* Still open while OpenCode downloads: a change goes to the order kept on the server. */}
              <Checkbox checked={demo} disabled={busy} aria-describedby="first-run-demo-hint" onChange={(e) => { const on = (e.target as HTMLInputElement).checked; setDemo(on); if (kept.current) void keep(on); }} />
              <span class="first-run-demo-text">
                <strong>{tr('firstRun.demo')}</strong>
                <span class="meta" id="first-run-demo-hint">{tr('firstRun.demoHint', { folder: (s.firstTime?.parent ?? '').split(/[\\/]/).filter(Boolean).pop() ?? '' })}</span>
              </span>
            </label>
          </Sheet>
          {!downloading && (
            <div class="first-run-actions">
              {primary && (
                <Button variant="primary" type="button" class="first-run-go" disabled={busy || (chosen === 'try' && !x.v)} ariaDescribedby={chosen === 'try' ? `${noteId} ${lineId}` : lineId} onClick={onPrimary}>
                  {tr(primary)}
                </Button>
              )}
              {primary && <span class="meta grow" id={lineId}>{line}</span>}
              {!ready && <Button variant="link" type="button" class="first-run-later" disabled={busy} onClick={() => void start()}>{tr('firstRun.later')}</Button>}
            </div>
          )}
        </div>
      </Page>
    </main>
  );
}
