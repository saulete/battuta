import { useEffect, useState } from 'preact/hooks';
import { api } from '../../../api.ts';
import { appState, now, t } from '../../../store.ts';
import { rowTime } from '../../../routines.ts';
import { showToast } from '../../../toast.ts';
import { BannerBar, Button, Field, ListRow, Select, StatusBadge, Switch } from '../../../design/primitives.tsx';
import { ConfirmBox } from '../parts.tsx';
import { MAIL_ROUTINE_SEND_CAP, type MailRoutineSendView } from '../../../../../src/shared/mail-routine-send.ts';

const CAPS = Array.from({ length: MAIL_ROUTINE_SEND_CAP.max - MAIL_ROUTINE_SEND_CAP.min + 1 }, (_, i) => MAIL_ROUTINE_SEND_CAP.min + i);

/**
 * «Correo» in the Ajustes of a routine with steps (core/mail/routine-send/): «Puede enviar correo sin
 * preguntarme», turned on only after the warning says what it means; its cap in 24 hours; what it
 * sent without the person's click; and, when its steps changed, «Volver a permitir». The server
 * decides everything; this paints what it answers. A flow none of whose steps sends mail (`sends`
 * false) has no section, unless a permission given before still stands or it sent something: then it
 * stays, so it can be turned off.
 */
export function MailSendSection({ routineId, sends }: { routineId: string; sends: boolean }) {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const [view, setView] = useState<MailRoutineSendView | null>(null);
  const [failed, setFailed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let on = true;
    setFailed(false);
    void api.mail.routineSend(routineId).then((v) => { if (on) setView(v); }, () => { if (on) setFailed(true); });
    return () => { on = false; };
  }, [routineId]);

  const change = async (body: { allowed?: boolean; cap?: number }, done: string) => {
    if (busy) return;
    setBusy(true);
    try { setView(await api.mail.setRoutineSend(routineId, body)); showToast(done); } catch { showToast(tr('mailRoutine.failed')); } finally { setBusy(false); }
  };
  const cap = view?.cap ?? MAIL_ROUTINE_SEND_CAP.default;
  const noAccounts = !!view && view.accounts.total === 0;

  const body = failed
    ? <p class="meta" role="alert">{tr('mailRoutine.loadFailed')}</p>
    : !view
      ? <p class="meta" role="status">{tr('mailRoutine.loading')}</p>
      : (
        <div class="rt-settings-read">
          <Field inline label={tr('mailRoutine.toggle')} hint={view.allowed ? tr('mailRoutine.warning', { n: cap }) : tr('mailRoutine.off')}>
            <Switch checked={view.allowed} disabled={busy}
              {...(noAccounts && !view.allowed ? { offReason: tr('mailRoutine.noAccounts') } : {})}
              onChange={(on) => (on ? setConfirming(true) : void change({ allowed: false }, tr('mailRoutine.nowOff')))} />
          </Field>
          {confirming && (
            <ConfirmBox
              text={tr('mailRoutine.warning', { n: cap })}
              action={tr('mailRoutine.toggle')}
              onYes={() => { setConfirming(false); void change({ allowed: true }, tr('mailRoutine.nowAllowed')); }}
              onNo={() => setConfirming(false)}
            />
          )}
          {view.stale && (
            <BannerBar tone="amber" action={<Button size="sm" disabled={busy} onClick={() => void change({ allowed: true }, tr('mailRoutine.nowAllowed'))}>{tr('mailRoutine.allowAgain')}</Button>}>
              {tr('mailRoutine.stale')}
            </BannerBar>
          )}
          {view.allowed && view.accounts.covered < view.accounts.total && (
            <p class="rt-settings-desc">
              {tr('mailRoutine.newAccount', { covered: view.accounts.covered, total: view.accounts.total })}{' '}
              <Button variant="link" type="button" disabled={busy} onClick={() => void change({ allowed: true }, tr('mailRoutine.nowAllowed'))}>{tr('mailRoutine.allowAgain')}</Button>
            </p>
          )}
          <Field layout="row" id={`rt-mail-cap-${routineId}`} label={tr('mailRoutine.cap')} hint={tr('mailRoutine.used', { n: view.used, cap })}>
            <Select size="sm" value={String(cap)} disabled={busy} onChange={(e) => void change({ cap: Number((e.target as HTMLSelectElement).value) }, tr('mailRoutine.capSaved'))}>
              {CAPS.map((n) => <option key={n} value={String(n)}>{n}</option>)}
            </Select>
          </Field>
          <h3 class="rt-settings-desc">{tr('mailRoutine.recent')}</h3>
          {view.recent.length === 0
            ? <p class="meta">{tr('mailRoutine.recentEmpty')}</p>
            : (
              <div>
                {view.recent.map((r, i) => (
                  <ListRow
                    key={`${r.at}-${i}`}
                    layout="line"
                    title={r.subject || tr('mailRoutine.noSubject')}
                    subtitle={`${tr('mailRoutine.to')} ${r.recipients.join(', ')}`}
                    meta={rowTime(lang, r.at, now.value)}
                    badge={r.state === 'unknown' ? <StatusBadge tone="amber">{tr('mailRoutine.unknown')}</StatusBadge> : null}
                  />
                ))}
              </div>
            )}
        </div>
      );

  if (!sends && !failed && !(view && (view.allowed || view.stale || view.recent.length > 0))) return null;
  return (
    <section class="rt-settings-sec" aria-labelledby="rt-mail-send-h">
      <h2 id="rt-mail-send-h" class="rt-settings-h">{tr('mailRoutine.title')}</h2>
      {body}
    </section>
  );
}
