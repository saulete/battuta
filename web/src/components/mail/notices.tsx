import type { Key } from '../../../../src/shared/i18n/t.ts';
import type { MailAccountBrief, MailInboxView, MailSyncLine } from '../../../../src/shared/mail.ts';
import { BannerBar, Button, EmptyNotice } from '../../design/primitives.tsx';
import { appState, go, now, t } from '../../store.ts';
import { ACTION_LABEL, MAIL_REASONS } from '../../mail-reasons.ts';
import { MailLegacyNotice } from './legacy.tsx';

export interface MailNoticesProps {
  view: MailInboxView | null;
  accounts: MailAccountBrief[];
  troubles: Array<[string, MailSyncLine]>;
  expiring: MailAccountBrief[];
  signInLink: { id: string; url: string } | null;
  previousBusy: boolean;
  previousClosed: boolean;
  /** No account is picked: «Todas las cuentas». */
  allAccounts: boolean;
  loading: boolean;
  error: string;
  emptyKey: Key;
  /** The chosen real folder is outside the pass's cap: it says so instead of «no tiene correo». */
  folderNotRead?: boolean;
  hasItems: boolean;
  nameOf: (id: string) => string;
  onAct: (action: string, id: string) => void;
  onReload: () => void;
  onClassifyPrevious: () => void;
  onDismissPrevious: () => void;
}

/** What the list says above its rows: the model, the accounts that need the person, the old mail. */
export function MailNotices(props: MailNoticesProps): preact.JSX.Element {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const { view, troubles, expiring, signInLink, previousBusy, previousClosed, allAccounts, loading, error, hasItems, folderNotRead, nameOf, onAct } = props;
  return (
    <>
      <MailLegacyNotice />
      {folderNotRead ? (
        <BannerBar tone="neutral" icon="info" action={<Button size="sm" variant="ghost" onClick={() => go('settings', 'mailLimits')}>{tr('mail.folderNotReadAction')}</Button>}>
          <strong>{tr('mail.folderNotRead')}</strong> <span>{tr('mail.folderNotReadBody')}</span>
        </BannerBar>
      ) : null}
      {view && !view.model ? (
        <BannerBar tone="accent" icon="info" action={<Button size="sm" variant="ghost" onClick={() => go('settings', 'mail')}>{tr('mail.rulesOnlyAction')}</Button>}>
          <strong>{tr('mail.rulesOnly')}</strong> <span>{tr('mail.rulesOnlyBody')}</span>
        </BannerBar>
      ) : view && !view.criteria ? (
        <BannerBar tone="accent" icon="info" action={<Button size="sm" variant="ghost" onClick={() => go('settings', 'mail')}>{tr('mail.criteriaAction')}</Button>}>
          <strong>{tr('mail.criteriaTitle')}</strong> <span>{tr('mail.criteriaBody')}</span>
        </BannerBar>
      ) : null}
      {troubles.map(([id, line]) => {
        const why = line.reason ? MAIL_REASONS[line.reason] : null;
        const action = why?.action ?? 'retry';
        return (
          <div key={id} data-mail-reason={line.reason ?? 'error'}>
            <BannerBar tone="amber" icon={action === 'password' ? 'key' : 'alert'} action={<Button size="sm" variant="ghost" onClick={() => onAct(action, id)}>{tr(ACTION_LABEL[action])}</Button>}>
              <strong>{why ? tr(why.title, { name: nameOf(id) }) : tr('mail.syncError', { name: nameOf(id) })}</strong>
              {why?.hint ? <span> <span>{tr(why.hint)}</span></span> : null}
              {signInLink?.id === id ? <span> <span>{tr('settingsMail.ms.blocked')}</span> <a href={signInLink.url} target="_blank" rel="noopener noreferrer">{tr('settingsMail.ms.openPage')}</a></span> : null}
            </BannerBar>
          </div>
        );
      })}
      {expiring.map((a) => (
        <div key={`secret-${a.id}`} data-mail-secret={a.id}>
          <BannerBar tone="amber" icon="key" action={<Button size="sm" variant="ghost" onClick={() => go('settings', 'mail')}>{tr('mail.reason.actionReview')}</Button>}>
            <strong>{tr(a.secretExpiresAt! < now.value ? 'mail.secretExpiredTitle' : 'mail.secretSoonTitle', { name: a.name })}</strong> <span>{tr('mail.secretSoonHint')}</span>
          </BannerBar>
        </div>
      ))}
      {error ? (
        <div class="bt-mail-state" role="alert">
          <p class="ds-meta">{tr('mail.loadError')}</p>
          <Button size="sm" onClick={props.onReload}>{tr('mail.retry')}</Button>
        </div>
      ) : null}
      {loading && !view ? <p class="ds-meta bt-mail-loading" role="status">{tr('mail.loading')}</p> : null}
      {!loading && !hasItems && !error && !folderNotRead ? <EmptyNotice class="bt-mail-empty">{tr(props.emptyKey)}</EmptyNotice> : null}
      {view?.filter === 'all' && allAccounts && !previousClosed && view.previous && view.previous.count > 0 && view.model && view.criteria ? (
        <div class="bt-mail-previous" data-mail-previous={view.previous.count}>
          <BannerBar
            tone="accent"
            icon="info"
            action={
              <span class="bt-mail-previous-actions">
                <Button
                  size="sm"
                  disabled={previousBusy || view.previous.left <= 0}
                  ariaBusy={previousBusy}
                  onClick={props.onClassifyPrevious}
                >
                  {tr(view.previous.tokens > view.previous.left ? 'mail.previousNowPart' : 'mail.previousNow')}
                </Button>
                <Button size="sm" variant="ghost" disabled={previousBusy} onClick={props.onDismissPrevious}>{tr('mail.previousLater')}</Button>
              </span>
            }
          >
            <strong>{view.previous.total > view.previous.count
              ? tr('mail.previousTitleMore', {
                n: view.previous.count.toLocaleString(lang),
                total: view.previous.total.toLocaleString(lang),
              })
              : view.previous.count === 1
                ? tr('mail.previousTitleOne')
                : tr('mail.previousTitle', { n: view.previous.count.toLocaleString(lang) })}</strong>{' '}
            <span>{view.previous.tokens > view.previous.left
              ? tr(view.previous.count === 1 ? 'mail.previousBodyNoFitOne' : 'mail.previousBodyNoFit')
              : tr(view.previous.count === 1 ? 'mail.previousBodyOne' : 'mail.previousBody', {
                tokens: view.previous.tokens.toLocaleString(lang),
                percent: Math.round((view.previous.tokens / Math.max(1, view.previous.maxTokens)) * 100),
                left: view.previous.left.toLocaleString(lang),
              })}</span>
          </BannerBar>
        </div>
      ) : null}
    </>
  );
}
