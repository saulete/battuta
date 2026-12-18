import { useState } from 'preact/hooks';
import type { MailMoveLabel, MailThreadRow } from '../../../../src/shared/mail.ts';
import { api } from '../../api.ts';
import { Button } from '../../design/primitives.tsx';
import { moveThreads } from '../../mail-move.ts';
import { mailAccount } from '../../mail.ts';
import { t } from '../../store.ts';
import { MailRow } from './row.tsx';

/**
 * The end of the list: «Ver más» within the page Battuta keeps, and «Cargar más» for a folder that
 * has more mail in the account than its cap. Those rows come when they are asked for, keep their
 * headers and open like any other; the folder's cap does not move. Only the rows it loaded are kept
 * here, so the next click starts where the last one ended.
 */
export function MailMore({ hasMore, onMore, hasOlder, folder, showAccount, letters, onOpen }: {
  hasMore: boolean;
  onMore: () => void;
  hasOlder?: boolean;
  folder: { account: string; name: string } | null;
  showAccount: boolean;
  letters: boolean;
  onOpen: (id: string) => void;
}): preact.JSX.Element | null {
  const tr = t.value;
  const [extra, setExtra] = useState<MailThreadRow[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const canAskOlder = !!folder && !!hasOlder && !done;

  const older = async (): Promise<void> => {
    if (!folder || busy) return;
    setBusy(true);
    setError('');
    try {
      const page = await api.mail.folderMore(folder.account || mailAccount.value, folder.name);
      setExtra((known) => {
        const seen = new Set(known.map((row) => row.id));
        return [...known, ...page.threads.filter((row) => !seen.has(row.id))];
      });
      if (!page.threads.length || !page.hasMore) setDone(true);
    } catch {
      setError(tr('mail.loadOlderFailed'));
    } finally {
      setBusy(false);
    }
  };

  if (!hasMore && !canAskOlder && !extra.length) return null;
  return (
    <>
      {extra.length ? (
        <div class="bt-mail-rows">
          {extra.map((thread) => (
            <MailRow
              key={thread.id}
              thread={thread}
              selected={false}
              cursor={false}
              checked={false}
              selecting={false}
              selectable={false}
              showLabel={false}
              showAccount={showAccount}
              letters={letters}
              moving={false}
              onCheck={() => undefined}
              onRow={onOpen}
              onFocus={() => undefined}
              onMove={(id: string, label: MailMoveLabel) => { void moveThreads([id], label); }}
            />
          ))}
        </div>
      ) : null}
      {hasMore || canAskOlder ? (
        <div class="bt-mail-more">
          {hasMore ? <Button size="sm" onClick={onMore}>{tr('mail.more')}</Button> : null}
          {canAskOlder ? <Button size="sm" disabled={busy} onClick={() => void older()}>{busy ? tr('mail.loadOlderBusy') : tr('mail.loadOlder')}</Button> : null}
        </div>
      ) : null}
      {error ? <p class="ds-meta bt-mail-more-error" role="alert">{error}</p> : null}
    </>
  );
}
