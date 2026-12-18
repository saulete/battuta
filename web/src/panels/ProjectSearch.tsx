import { useEffect, useRef, useState } from 'preact/hooks';
import { t, openInFiles } from '../store.ts';
import { api, ApiError, type ProjectSearchAnswer, type ReplaceOutcome, type SearchFileHit, type SearchFlags, type SearchMatch } from '../api.ts';
import { askConfirm } from '../confirm.ts';
import { showToast } from '../toast.ts';
import { Button, Field, IconButton, Input } from '../design/primitives.tsx';
import { splitPath, shortDir } from '../file-paths.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { MAX_QUERY, MAX_REPLACEMENT } from '../../../src/shared/project-search.ts';

/** Files sent in one «Reemplazar todos» call (the server takes at most 200). */
export const REPLACE_BATCH = 200;
/** A pause in the typing before the search goes. */
export const SEARCH_WAIT_MS = 300;
/** The signs on the three switches, as in the editors people know (their names are in the language files). */
const GLYPH = { case: 'Aa', word: 'ab', regex: '.*' };

/** At most this much of a line is shown before its match, so the match is in sight in a narrow column. */
export const LEAD_CHARS = 14;
/** What comes before the match: without its indentation, and cut to its last LEAD_CHARS characters (never half a surrogate pair). */
export function leadOf(m: SearchMatch): { text: string; cut: boolean } {
  let text = m.text.slice(0, m.at).replace(/^\s+/, '');
  let cut = m.cutStart;
  if (text.length > LEAD_CHARS) {
    text = text.slice(-LEAD_CHARS);
    if (/^[\udc00-\udfff]/.test(text)) text = text.slice(1);
    cut = true;
  }
  return { text, cut };
}

/** Why a file was not changed, in words. */
const WHY: Record<string, Key> = {
  forbidden: 'projectSearch.why.forbidden', secret: 'projectSearch.why.secret', link: 'projectSearch.why.link', outside: 'projectSearch.why.outside',
  binary: 'projectSearch.why.binary', 'too-big': 'projectSearch.why.tooBig', damaged: 'projectSearch.why.damaged', slow: 'projectSearch.why.slow',
  denied: 'projectSearch.why.denied', encoding: 'projectSearch.why.encoding', busy: 'projectSearch.why.busy',
};
const whyText = (o: ReplaceOutcome) => {
  const tr = t.value;
  if (o.status === 'changed') return tr('projectSearch.why.changed');
  if (o.status === 'done') return '';
  const key = WHY[o.why];
  return key ? tr(key) : tr('projectSearch.why.other', { detail: o.why });
};

/** The report of a replace: what was changed, and every file that was not and why. */
export interface ReplaceReport { done: { path: string; replaced: number }[]; not: { path: string; why: string }[] }

/**
 * «Buscar en el proyecto» (spec 6), in the left column of Ficheros: text in the files
 * the tree shows, literal unless asked (case, whole word, regular expression), grouped by file with
 * each line and its match highlighted (as text, never HTML). A match opens its file at its line.
 * Where the page may write: a replacement, «Reemplazar» per match and «Reemplazar todos» after a
 * confirmation with the numbers; the server reads each file again and leaves one that changed since
 * the search, and the report says exactly which files changed and which did not. `onReplaced` gets
 * the files changed, so their open tabs catch up.
 */
export function ProjectSearch({ kind, id, writable, hidden, focusAt, onReplaced, onClose }: {
  kind: 'session' | 'project' | 'outside'; id: string; writable: boolean; /** «Ver lo ignorado» in the tree: search there too. */ hidden: boolean;
  /** Grows when the search field should take the focus again (the shortcut). */ focusAt: number;
  onReplaced: (done: { path: string; etag: string }[]) => void; onClose: () => void;
}) {
  const tr = t.value;
  const [query, setQuery] = useState('');
  const [flags, setFlags] = useState<SearchFlags>({ matchCase: false, wholeWord: false, regex: false });
  const [replacement, setReplacement] = useState('');
  const [answer, setAnswer] = useState<{ for: string; r: ProjectSearchAnswer } | null>(null);
  /** `field` marks an error in what was typed, which goes under the field and marks it invalid. */
  const [error, setError] = useState<{ text: string; field: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [report, setReport] = useState<ReplaceReport | null>(null);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  /** Bumps to search again (after a replace). */
  const [again, setAgain] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  /** Ids of this panel's elements: two panels on screen never share one. */
  const uid = useRef(`psearch-${Math.random().toString(36).slice(2, 10)}`).current;
  useEffect(() => { input.current?.focus(); input.current?.select(); }, [focusAt]);
  const key = JSON.stringify([query, flags, hidden]);
  useEffect(() => {
    setError(null);
    if (!query) { setAnswer(null); setBusy(false); return; }
    const ac = new AbortController();
    setBusy(true);
    const timer = setTimeout(() => {
      void api.panel.search(kind, id, query, { ...flags, hidden }, ac.signal).then(
        (r) => { if (!ac.signal.aborted) { setAnswer({ for: key, r }); setBusy(false); } },
        (e: unknown) => {
          if (ac.signal.aborted) return;
          setBusy(false);
          setAnswer(null);
          const text = e instanceof ApiError && e.message === 'bad-regex' ? tr('projectSearch.badRegex') : e instanceof ApiError && e.message === 'busy' ? tr('projectSearch.busy') : tr('projectSearch.failed', { detail: e instanceof ApiError ? e.message : '' });
          setError({ text, field: e instanceof ApiError && e.message === 'bad-regex' });
        },
      );
    }, SEARCH_WAIT_MS);
    return () => { clearTimeout(timer); ac.abort(); };
  }, [key, kind, id, again]);
  const r = answer?.for === key ? answer.r : null;
  const total = r ? r.files.reduce((n, f) => n + f.count, 0) : 0;
  const toggle = (k: keyof SearchFlags) => setFlags({ ...flags, [k]: !flags[k] });

  /** Sends the files in batches; what came back for each, in order. */
  const send = async (files: { path: string; etag: string; count: number; only?: { line: number; col: number; len: number } }[]): Promise<ReplaceOutcome[]> => {
    const out: ReplaceOutcome[] = [];
    for (let i = 0; i < files.length; i += REPLACE_BATCH) {
      const batch = files.slice(i, i + REPLACE_BATCH);
      try {
        out.push(...(await api.panel.replaceText(kind, id, { query, options: flags, replacement, files: batch })).results);
      } catch (e) {
        // This batch did not go: none of its files was touched, and the report says so.
        const why = e instanceof ApiError ? e.message : 'error';
        out.push(...batch.map((f): ReplaceOutcome => ({ path: f.path, status: 'failed', why })));
      }
    }
    return out;
  };
  const finish = (results: ReplaceOutcome[]) => {
    const done = results.filter((o): o is Extract<ReplaceOutcome, { status: 'done' }> => o.status === 'done');
    if (done.length) onReplaced(done.map((o) => ({ path: o.path, etag: o.etag })));
    setAgain((n) => n + 1);
    return { done: done.map((o) => ({ path: o.path, replaced: o.replaced })), not: results.filter((o) => o.status !== 'done').map((o) => ({ path: o.path, why: whyText(o) })) };
  };
  const replaceOne = async (f: SearchFileHit, m: SearchMatch) => {
    if (replacing) return;
    setReplacing(true);
    try {
      const out = finish(await send([{ path: f.path, etag: f.etag, count: f.count, only: { line: m.line, col: m.col, len: m.len } }]));
      if (out.not.length) setReport(out);
      else { setReport(null); showToast(tr('projectSearch.replacedOne', { path: f.path, line: m.line })); }
    } finally { setReplacing(false); }
  };
  const replaceEvery = () => {
    if (!r || !r.files.length || replacing) return;
    const files = r.files;
    const n = files.reduce((s, f) => s + f.count, 0);
    askConfirm({
      title: tr(n === 1 ? 'projectSearch.confirmTitleOne' : files.length === 1 ? 'projectSearch.confirmTitleFile' : 'projectSearch.confirmTitle', { n, m: files.length }),
      body: [tr(replacement ? 'projectSearch.confirmWith' : 'projectSearch.confirmEmpty', { text: replacement }), tr('projectSearch.confirmSafe'), r.more ? tr('projectSearch.confirmMore') : ''].filter(Boolean).join(' '),
      action: tr('projectSearch.replaceAll'),
      onYes: async () => {
        setReplacing(true);
        try { setReport(finish(await send(files.map((f) => ({ path: f.path, etag: f.etag, count: f.count }))))); } finally { setReplacing(false); }
      },
    });
  };
  const open = (f: SearchFileHit, m: SearchMatch) => openInFiles(kind, id, { path: f.path, line: m.line, col: m.col + 1 });
  const foldFile = (path: string) => { const next = new Set(folded); if (next.has(path)) next.delete(path); else next.add(path); setFolded(next); };

  return (
    <div class="psearch" role="search">
      <div class="psearch-head">
        <span class="psearch-title">{tr('projectSearch.title')}</span>
        <IconButton icon="folder" label={tr('projectSearch.back')} onClick={onClose} />
      </div>
      <div class="psearch-row">
        <Field class="psearch-control" hideLabel label={tr('projectSearch.placeholder')} error={error?.field ? error.text : undefined}>
          <Input ref={input} class="psearch-input" type="search" maxLength={MAX_QUERY} value={query} placeholder={tr('projectSearch.placeholder')} aria-label={tr('projectSearch.placeholder')}
            onInput={(e) => { setQuery((e.target as HTMLInputElement).value); setReport(null); }}
            onKeyDown={(e) => { if (e.key === 'Escape' && query) { e.stopPropagation(); setQuery(''); } }} />
        </Field>
      </div>
      <div class="psearch-flags" role="group" aria-label={tr('projectSearch.how')}>
        <button type="button" class={`psearch-flag mono${flags.matchCase ? ' on' : ''}`} aria-pressed={flags.matchCase} title={tr('projectSearch.matchCase')} aria-label={tr('projectSearch.matchCase')} onClick={() => toggle('matchCase')}>{GLYPH.case}</button>
        <button type="button" class={`psearch-flag mono${flags.wholeWord ? ' on' : ''}`} aria-pressed={flags.wholeWord} title={tr('projectSearch.wholeWord')} aria-label={tr('projectSearch.wholeWord')} onClick={() => toggle('wholeWord')}><u>{GLYPH.word}</u></button>
        <button type="button" class={`psearch-flag mono${flags.regex ? ' on' : ''}`} aria-pressed={flags.regex} title={tr('projectSearch.regex')} aria-label={tr('projectSearch.regex')} onClick={() => toggle('regex')}>{GLYPH.regex}</button>
      </div>
      {writable && (
        <div class="psearch-row">
          <Input class="psearch-input" type="text" maxLength={MAX_REPLACEMENT} value={replacement} placeholder={tr('projectSearch.replaceWith')} aria-label={tr('projectSearch.replaceWith')} onInput={(e) => setReplacement((e.target as HTMLInputElement).value)} />
          <Button disabled={!r || !r.files.length || replacing} onClick={replaceEvery}>{tr('projectSearch.replaceAll')}</Button>
        </div>
      )}
      <p class="meta tiny psearch-status" role="status">
        {error && !error.field ? error.text : (busy && !r ? tr('projectSearch.searching') : !query ? (hidden ? tr('projectSearch.hintHidden') : tr('projectSearch.hint')) : !r ? '' : !r.files.length ? tr('projectSearch.none')
          : tr(total === 1 ? 'projectSearch.countOne' : r.files.length === 1 ? 'projectSearch.countFile' : 'projectSearch.count', { n: total, m: r.files.length }))}
      </p>
      {r && (r.more || r.partial || r.slow.length > 0 || r.note) && (
        <p class="meta tiny psearch-note" role="note">
          {[r.note === 'git-refused' ? tr('projectSearch.gitRefused') : '', r.more ? tr('projectSearch.more') : '', r.partial ? tr('projectSearch.partial') : '', r.slow.length ? tr(r.slow.length === 1 ? 'projectSearch.slowOne' : 'projectSearch.slowN', { n: r.slow.length }) : ''].filter(Boolean).join(' ')}
        </p>
      )}
      {report && (
        <div class="psearch-report" role="status">
          <div class="psearch-report-head">
            <span class="grow">{report.done.length ? tr(report.done.length === 1 ? 'projectSearch.reportDoneOne' : 'projectSearch.reportDone', { n: report.done.reduce((s, d) => s + d.replaced, 0), m: report.done.length }) : tr('projectSearch.reportNone')}</span>
            <IconButton icon="close" label={tr('projectSearch.closeReport')} onClick={() => setReport(null)} />
          </div>
          {report.done.length > 0 && (
            <ul class="psearch-report-list">
              {report.done.map((d) => <li key={d.path}><span class="mono">{d.path}</span> <span class="meta">{tr(d.replaced === 1 ? 'projectSearch.changesOne' : 'projectSearch.changesN', { n: d.replaced })}</span></li>)}
            </ul>
          )}
          {report.not.length > 0 && (
            <>
              <p class="psearch-report-not">{tr(report.not.length === 1 ? 'projectSearch.reportNotOne' : 'projectSearch.reportNot', { n: report.not.length })}</p>
              <ul class="psearch-report-list">
                {report.not.map((d) => <li key={d.path}><span class="mono">{d.path}</span> <span class="meta">{d.why}</span></li>)}
              </ul>
            </>
          )}
        </div>
      )}
      {r && r.files.length > 0 && (
        <ul class="psearch-files">
          {r.files.map((f, fi) => {
            const { dir, name } = splitPath(f.path);
            const shut = folded.has(f.path);
            return (
              <li key={f.path} class="psearch-file">
                <span id={`${uid}-f${fi}`} hidden>{tr('projectSearch.inFile', { path: f.path })}</span>
                <button type="button" class="psearch-file-row" aria-expanded={!shut} title={f.path} onClick={() => foldFile(f.path)}>
                  <span class="mono psearch-name">{name}</span>
                  {dir && <span class="mono tree-dir">{shortDir(dir)}</span>}
                  <span class="psearch-count">{f.count}</span>
                </button>
                {!shut && (
                  <ul class="psearch-matches">
                    {f.matches.map((m) => (
                      <li key={`${m.line}:${m.col}`} class="psearch-match">
                        <button type="button" class="psearch-line" onClick={() => open(f, m)} aria-describedby={`${uid}-f${fi}`}>
                          <span class="mono psearch-ln">{m.line}</span>{' '}
                          <span class="mono psearch-text">
                            {(() => { const l = leadOf(m); return <>{l.cut ? '…' : ''}{l.text}<mark>{m.text.slice(m.at, m.at + m.len)}</mark>{m.text.slice(m.at + m.len)}{m.cutEnd ? '…' : ''}</>; })()}
                          </span>
                        </button>
                        {writable && <Button size="sm" class="psearch-one" disabled={replacing} onClick={() => void replaceOne(f, m)} ariaLabel={tr('projectSearch.replaceOneLabel', { path: f.path, line: m.line })}>{tr('projectSearch.replaceOne')}</Button>}
                      </li>
                    ))}
                    {f.matches.length < f.count && <li class="meta tiny psearch-cut">{tr('projectSearch.moreInFile', { n: f.count - f.matches.length })}</li>}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
