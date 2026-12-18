import { useEffect, useState } from 'preact/hooks';
import { t, appState, go, routeQuery } from '../store.ts';
import { api, ApiError } from '../api.ts';
import { cloudView, shownCloud } from '../usage.ts';
import { CLOUD_ROUTINES_URL } from '../routines.ts';
import { ago, elapsed } from '../format.ts';
import { showToast } from '../toast.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { Button, IconButton, StatusBadge } from '../design/primitives.tsx';
import { ComposerOff } from '../components/composer/Composer.tsx';
import type { ComponentChildren } from 'preact';
import type { CloudRunPage } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import type { Lang } from '../../../src/shared/i18n/t.ts';

/** The address of a cloud run within Rutinas: #/routines/n-:routineId/runs/:runId. */
export const cloudRunKey = (routineId: string, runId: string) => `n-${routineId}/runs/${runId}`;

/** The run an address of Rutinas points at, or null: `id` is the row's key, `rest` what follows it. */
export function cloudRunAddress(id: string | null, rest: string): { routineId: string; runId: string } | null {
  const m = /^runs\/([\w-]{1,100})$/.exec(rest);
  return id && /^n-[\w-]{1,100}$/.test(id) && m ? { routineId: id.slice(2), runId: m[1]! } : null;
}

/** A link to claude.ai the page may open (the server already kept only those). */
const claudeLink = (u: string | null) => (u && u.startsWith('https://claude.ai/') ? u : null);
/** A branch or pull request: GitHub or claude.ai. */
const outLink = (u: string | null) => (u && (u.startsWith('https://github.com/') || u.startsWith('https://claude.ai/')) ? u : null);

const STATUS: [RegExp, Key][] = [
  [/^(completed|complete|succeeded|success|done|finished)$/i, 'cloudRun.statusDone'],
  [/^(failed|failure|error|errored)$/i, 'cloudRun.statusFailed'],
  [/^(running|in_progress|active|pending|queued|started)$/i, 'cloudRun.statusRunning'],
  [/^(cancelled|canceled|stopped|aborted)$/i, 'cloudRun.statusCancelled'],
];
/** A run's status in words: the known ones translated, any other as claude.ai said it. */
export function cloudRunStatus(raw: string): string {
  const k = STATUS.find(([re]) => re.test(raw.trim()))?.[1];
  return k ? t.value(k) : raw.trim() || '—';
}

const when = (lang: Lang, at: number) => new Intl.DateTimeFormat(lang, { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' }).format(at);

type Problem = 'not-cached' | 'not-found' | 'failed';

/** What reading a cloud run needs: its page, why it could not be read, and reading it again. */
export interface CloudRunState {
  page: CloudRunPage | null;
  problem: Problem | null;
  loading: boolean;
  load: () => void;
  busy: boolean;
  /** The routine's name, from the run's page or the cached list; its id when neither knows it. */
  routineName: string;
}

/**
 * A cloud run's page (GET, never the service session): read on opening, and again only on the
 * person's click (`load`). Shared by its screen and by its document inside a routine's canvas (4B).
 */
export function useCloudRunPage(routineId: string, runId: string): CloudRunState {
  const [page, setPage] = useState<CloudRunPage | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [loading, setLoading] = useState(false);
  const read = () => api.cloudRun(routineId, runId).then(
    (p) => { setPage(p); setProblem(null); },
    (e: unknown) => { setPage(null); setProblem(e instanceof ApiError && e.status === 404 && (e.message === 'not-cached' || e.message === 'not-found') ? e.message : 'failed'); },
  );
  useEffect(() => {
    setPage(null); setProblem(null);
    void read();
    // The routine's name, from the cached list (a GET) when the page opened here first.
    if (!shownCloud.value.at) void api.cloud().then((c) => { if (!shownCloud.value.at) cloudView.value = c; }, () => {});
  }, [routineId, runId]);
  // On a click only: a hidden service session reads the runs from claude.ai again.
  const load = () => {
    setLoading(true);
    void api.cloudRuns(routineId).then(() => read(), (e: unknown) => { showToast(t.value('cloudRun.loadFailed', { detail: e instanceof Error ? e.message : '' })); }).finally(() => setLoading(false));
  };
  const routineName = page?.routineName ?? shownCloud.value.routines.find((r) => r.id === routineId)?.name ?? routineId;
  return { page, problem, loading, load, busy: loading || shownCloud.value.busy, routineName };
}

/**
 * The screen of a cloud run (spec 6, mockup Sesion-nube): its conversation is on claude.ai, so
 * here only what list_runs gave, as plain text. Opening it only reads Battuta's saved list (GET, spec
 * 4.3): if the routine's runs were never read, «Cargar ejecuciones» reads them, on the user's click.
 */
export function CloudRun({ routineId, runId }: { routineId: string; runId: string }) {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const { page, problem, loading, load, busy, routineName } = useCloudRunPage(routineId, runId);
  // Back to the routine it belongs to, keeping the project the address had.
  const back = () => go('routines', `n-${routineId}`, undefined, { project: routeQuery.value.get('project') });
  const run = page?.run;
  const loadButton = (primary: boolean) => <Button variant={primary ? 'primary' : undefined} type="button" disabled={busy} onClick={load}>{tr(loading ? 'cloudRun.loading' : 'cloudRun.load')}</Button>;
  const facts: [Key, ComponentChildren][] = run ? [
    ['cloudRun.factStatus', cloudRunStatus(run.status)],
    ...(run.at !== null ? [['cloudRun.factWhen', when(lang, run.at)] as [Key, string]] : []),
    ...(run.durationMs !== null ? [['cloudRun.factDuration', elapsed(lang, run.durationMs)] as [Key, string]] : []),
    ...(run.branch ? [['cloudRun.factBranch', <code class="code-chip">{run.branch}</code>] as [Key, ComponentChildren]] : []),
    ...(outLink(run.link) ? [['cloudRun.factLink', <a href={outLink(run.link)!} target="_blank" rel="noopener noreferrer" class="cloud-run-link">{run.link}</a>] as [Key, ComponentChildren]] : []),
  ] : [];
  const meta = run ? [cloudRunStatus(run.status), run.at !== null ? when(lang, run.at) : null, run.durationMs !== null ? elapsed(lang, run.durationMs) : null].filter(Boolean).join(' · ') : '';
  return (
    <section class="session cloud-run">
      <div class="session-main">
        <div class="tab-band">
          <header class="session-head">
            <div class="title-row">
              <IconButton icon="chevron-left" label={tr('cloudRun.back')} class="phone-only back" onClick={back} />
              <div class="title-main">
                <Button variant="link" class="cloud-run-crumb" type="button" onClick={back}>{routineName} /</Button>
                <h1 class="session-name">{run ? run.title || tr('cloudRun.untitled') : tr('cloudRun.untitled')}</h1>
              </div>
            </div>
            <div class="title-sub">
              <StatusBadge icon="cloud">{tr('cloudRun.chip')}</StatusBadge>
              {meta && <span class="meta">{meta}</span>}
            </div>
          </header>
        </div>
        <div class="session-banner">
          <div class="banner-line">
            <span class="banner-icon"><DesignIcon name="cloud" size={15} /></span>
            <span class="banner-text" role="status">{tr('cloudRun.banner')}</span>
            <a class="ds-btn ds-btn--primary cloud-run-open" href={claudeLink(run?.url ?? null) ?? CLOUD_ROUTINES_URL} target="_blank" rel="noopener noreferrer">{tr('cloud.open')}</a>
          </div>
        </div>
        <div class="chat">
          <div class="chat-col">
            {run && (
              <>
                {run.at !== null && <div class="day-line" aria-hidden="true"><span /><span class="meta">{when(lang, run.at)}</span><span /></div>}
                <h2 class="meta cloud-run-from" id="cloud-run-from">{tr('cloudRun.summaryFrom')}</h2>
                {/* As text, never markdown or HTML: it comes from outside Battuta. */}
                <div class="msg assistant" role="group" aria-labelledby="cloud-run-from"><div class="text cloud-run-summary">{run.summary ?? tr('cloudRun.noSummary')}</div></div>
                <dl class="cloud-run-facts">
                  {facts.map(([k, v]) => <div key={k} class="cloud-run-fact"><dt>{tr(k)}</dt><dd>{v}</dd></div>)}
                </dl>
                <p class="meta cloud-run-read">{tr('cloudRun.readAgo', { when: ago(lang, page!.readAt) })} · <Button variant="link" type="button" disabled={busy} onClick={load}>{tr(loading ? 'cloudRun.loading' : 'cloudRun.readAgain')}</Button></p>
              </>
            )}
            {problem === 'not-cached' && (
              <div class="panel cloud-run-empty">
                <div class="cloud-run-say" role="status"><strong>{tr('cloudRun.notCachedTitle')}</strong><span class="meta">{tr('cloudRun.notCachedText')}</span></div>
                <div class="actions">{loadButton(true)}</div>
              </div>
            )}
            {problem === 'not-found' && (
              <div class="panel cloud-run-empty">
                <span role="status">{tr('cloudRun.notFound')}</span>
                <div class="actions">{loadButton(false)}</div>
              </div>
            )}
            {problem === 'failed' && <p class="error">{tr('cloudRun.readFailed')}</p>}
            <div class="actions"><Button class="cloud-run-back" type="button" onClick={back}>{tr('cloudRun.back')}</Button></div>
          </div>
        </div>
        <div class="composer-area desk-only">
          <ComposerOff placeholder={tr('cloudRun.placeholder')} rows={2} />
        </div>
      </div>
    </section>
  );
}
