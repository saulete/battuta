import { useEffect, useRef, useState } from 'preact/hooks';
import type { MailMoveLabel, MailSearchPage, MailSearchView, MailThreadRow } from '../../../../src/shared/mail.ts';
import { api } from '../../api.ts';
import { Button, ColumnSearch, GroupHeading, IconButton } from '../../design/primitives.tsx';
import { closeMailSearch, mailSearchText, startMailSearch, type MailSearchState } from '../../mail.ts';
import { moveThreads } from '../../mail-move.ts';
import { t } from '../../store.ts';
import { folderLabelOf } from './folders.tsx';
import { MailRow } from './row.tsx';

/** The search of the mail screen, above the list and above the results: Enter searches, Esc closes. */
export function MailSearchBar({ busy, onCancel, active, class: cls }: {
  busy?: boolean;
  onCancel?: () => void;
  active?: boolean;
  class?: string;
}): preact.JSX.Element {
  const tr = t.value;
  return (
    <div class={['bt-mail-tools', 'bt-mail-searchbar', cls ?? ''].filter(Boolean).join(' ')} role="search">
      <div class="bt-mail-toolrow">
        <ColumnSearch
          value={mailSearchText.value}
          placeholder={tr('mail.searchPlaceholder')}
          onInput={(value) => {
            mailSearchText.value = value;
            if (!value && active) closeMailSearch();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); startMailSearch(mailSearchText.value); }
            else if (e.key === 'Escape') { e.preventDefault(); closeMailSearch(); }
          }}
        />
        {busy && onCancel ? <Button size="sm" onClick={onCancel}>{tr('mail.searchCancel')}</Button> : null}
        {active ? <IconButton icon="close" label={tr('mail.searchClose')} onClick={closeMailSearch} /> : null}
      </div>
    </div>
  );
}

/**
 * The results: first what Battuta has, then — only when the person asks — the account's own answer,
 * marked «de tu cuenta» and openable (its body comes when it is opened). The second step can be
 * cancelled while it runs, and a new search or another view cancels it too.
 */
export function MailSearchResults({ state, onOpen }: { state: MailSearchState; onOpen: (id: string) => void }): preact.JSX.Element {
  const tr = t.value;
  const [local, setLocal] = useState<MailSearchView | null>(null);
  const [account, setAccount] = useState<MailSearchPage | null>(null);
  const [phase, setPhase] = useState<'idle' | 'busy' | 'done'>('idle');
  const [problem, setProblem] = useState('');
  const [loading, setLoading] = useState(true);
  const running = useRef<AbortController | null>(null);
  const scope = scopeName(state, tr);
  const folder = state.folder?.name;

  useEffect(() => {
    const stop = new AbortController();
    let dropped = false;
    setLoading(true);
    setProblem('');
    api.mail.search(state.query, state.filter, state.account || undefined, folder, stop.signal)
      .then((view) => { if (!dropped) setLocal(view); })
      .catch((e: unknown) => { if (!dropped && !(e instanceof DOMException && e.name === 'AbortError')) setProblem(tr('mail.searchFailed')); })
      .finally(() => { if (!dropped) setLoading(false); });
    return () => { dropped = true; stop.abort(); };
  }, [state.query, state.filter, state.account, folder]);

  // Another view or another search: whatever the account was answering is cancelled with its connection.
  useEffect(() => () => {
    running.current?.abort();
    running.current = null;
  }, []);

  const ask = (): void => {
    running.current?.abort();
    const stop = new AbortController();
    running.current = stop;
    setPhase('busy');
    setProblem('');
    api.mail.searchAccount(state.query, state.filter, state.account || undefined, folder, stop.signal)
      .then((page) => { if (!stop.signal.aborted) { setAccount(page); setPhase('done'); } })
      .catch((e: unknown) => {
        if (stop.signal.aborted) return;
        setPhase('done');
        const message = e instanceof Error ? e.message : String(e);
        setProblem(message.includes('unsupported-charset') ? tr('mail.searchCharset') : tr('mail.searchAccountFailed'));
      });
  };

  const cancel = (): void => {
    running.current?.abort();
    running.current = null;
    setPhase('idle');
  };

  const rows = local?.threads ?? [];
  // The second step repeats what the first already shows: one message is one row, never twice.
  const found = (account?.threads ?? []).filter((thread) => !rows.some((row) => row.id === thread.id));
  const onMove = (id: string, label: MailMoveLabel): void => { void moveThreads([id], label); };
  const row = (thread: MailThreadRow): preact.JSX.Element => (
    <MailRow
      key={thread.id}
      thread={thread}
      selected={false}
      cursor={false}
      checked={false}
      selecting={false}
      selectable={false}
      showLabel={state.filter === 'all'}
      showAccount={!state.account}
      letters={false}
      moving={false}
      onCheck={() => undefined}
      onRow={onOpen}
      onFocus={() => undefined}
      onMove={onMove}
    />
  );

  return (
    <div class="bt-mail-list bt-mail-search">
      <MailSearchBar busy={phase === 'busy'} onCancel={cancel} active />
      <div class="bt-mail-listbody">
        <div class="bt-mail-searchhead">
          <GroupHeading label={tr('mail.searchResults', { q: state.query })} end={tr('mail.searchIn', { where: scope })} />
        </div>
        {loading ? <p class="ds-meta bt-mail-searchnote">{tr('mail.searchBusy')}</p> : null}
        {!loading && rows.length ? <div class="bt-mail-rows">{rows.map(row)}</div> : null}
        {!loading && !rows.length && !problem && phase !== 'done' ? (
          <p class="ds-meta bt-mail-searchnote">{tr('mail.searchEmptyLocal')}</p>
        ) : null}
        {phase !== 'busy' ? (
          <div class="bt-mail-searchmore">
            <Button size="sm" onClick={ask}>{account ? tr('mail.searchAgain') : tr('mail.searchAccount')}</Button>
          </div>
        ) : null}
        {problem ? <p class="ds-meta bt-mail-searchnote" role="alert">{problem}</p> : null}
        {found.length ? (
          <>
            <GroupHeading label={tr('mail.searchInAccount')} count={found.length} />
            <div class="bt-mail-rows">{found.map(row)}</div>
          </>
        ) : null}
        {phase === 'done' && !found.length && !problem ? (
          <p class="ds-meta bt-mail-searchnote">{rows.length ? tr('mail.searchEmptyAccount') : tr('mail.searchEmptyBoth')}</p>
        ) : null}
      </div>
    </div>
  );
}

/** The view the search was asked from, in the words of the column. */
function scopeName(state: MailSearchState, tr: typeof t.value): string {
  if (state.folder) return state.folder.display;
  return tr(folderLabelOf(state.filter));
}
