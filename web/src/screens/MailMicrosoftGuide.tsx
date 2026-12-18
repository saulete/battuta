import { t } from '../store.ts';
import { showToast } from '../toast.ts';
import { Button } from '../design/primitives.tsx';
import type { Key } from '../../../src/shared/i18n/t.ts';

/** Copies a text the person pastes elsewhere (the callback, the administrator's link). */
export async function copyText(text: string, done: Key): Promise<void> {
  const tr = t.value;
  try { await navigator.clipboard.writeText(text); showToast(tr(done)); } catch { showToast(text); }
}

/** The callback the person registers at Microsoft, with «Copiar». */
export function RedirectBox({ url }: { url: string }): preact.JSX.Element {
  const tr = t.value;
  return (
    <div class="mst-redirect">
      <span class="label">{tr('settingsMail.ms.redirect')}</span>
      <div class="mst-copy">
        <code>{url}</code>
        <Button size="sm" ariaLabel={tr('settingsMail.ms.copyRedirect')} onClick={() => void copyText(url, 'settingsMail.ms.copied')}>{tr('settingsMail.ms.copy')}</Button>
      </div>
    </div>
  );
}

/** Battuta's own sketches of each step (not Microsoft's screens): only shapes, hidden from readers. */
const SKETCHES: preact.JSX.Element[] = [
  <svg viewBox="0 0 150 84"><rect x="10" y="12" width="130" height="60" rx="6" class="sk-card" /><rect x="40" y="26" width="70" height="8" rx="3" class="sk-line" /><rect x="40" y="40" width="70" height="10" rx="3" class="sk-block" /><rect x="55" y="56" width="40" height="9" rx="4" class="sk-accent" /></svg>,
  <svg viewBox="0 0 150 84"><rect x="6" y="8" width="40" height="68" rx="4" class="sk-side" /><rect x="10" y="20" width="32" height="6" rx="2" class="sk-accent" /><rect x="10" y="32" width="28" height="5" rx="2" class="sk-line" /><rect x="54" y="10" width="44" height="10" rx="4" class="sk-accent" /><rect x="54" y="28" width="88" height="8" rx="3" class="sk-line" /><rect x="54" y="42" width="88" height="8" rx="3" class="sk-line" /></svg>,
  <svg viewBox="0 0 150 84"><circle cx="20" cy="22" r="6" class="sk-accent" /><rect x="32" y="18" width="90" height="8" rx="3" class="sk-line" /><circle cx="20" cy="42" r="6" class="sk-block" /><rect x="32" y="38" width="70" height="8" rx="3" class="sk-line" /><circle cx="20" cy="62" r="6" class="sk-block" /><rect x="32" y="58" width="100" height="8" rx="3" class="sk-line" /></svg>,
  <svg viewBox="0 0 150 84"><rect x="10" y="12" width="60" height="10" rx="3" class="sk-line" /><rect x="10" y="30" width="130" height="14" rx="4" class="sk-block sk-strong" /><rect x="16" y="35" width="96" height="4" rx="2" class="sk-accent" /><rect x="10" y="54" width="40" height="10" rx="4" class="sk-accent" /></svg>,
  <svg viewBox="0 0 150 84"><rect x="10" y="14" width="56" height="7" rx="3" class="sk-mid" /><rect x="72" y="12" width="68" height="11" rx="3" class="sk-soft" /><rect x="10" y="36" width="56" height="7" rx="3" class="sk-mid" /><rect x="72" y="34" width="68" height="11" rx="3" class="sk-soft" /><path d="M100 60 l10 10 l10 -10" class="sk-stroke" /></svg>,
  <svg viewBox="0 0 150 84"><rect x="10" y="12" width="14" height="14" rx="3" class="sk-accent" /><rect x="30" y="15" width="100" height="8" rx="3" class="sk-line" /><rect x="10" y="34" width="14" height="14" rx="3" class="sk-accent" /><rect x="30" y="37" width="80" height="8" rx="3" class="sk-line" /><rect x="10" y="56" width="14" height="14" rx="3" class="sk-block" /><rect x="30" y="59" width="90" height="8" rx="3" class="sk-line" /></svg>,
  <svg viewBox="0 0 150 84"><rect x="10" y="14" width="80" height="8" rx="3" class="sk-line" /><rect x="10" y="30" width="130" height="14" rx="4" class="sk-block" /><rect x="16" y="35" width="70" height="4" rx="2" class="sk-mid" /><rect x="10" y="54" width="50" height="10" rx="4" class="sk-accent" /></svg>,
  <svg viewBox="0 0 150 84"><circle cx="40" cy="36" r="14" class="sk-soft" /><rect x="28" y="54" width="24" height="18" rx="4" class="sk-soft" /><path d="M62 40 h40 M96 34 l8 6 l-8 6" class="sk-stroke" /><rect x="108" y="26" width="30" height="28" rx="5" class="sk-accent" /><path d="M114 40 l6 6 l12 -12" class="sk-check" /></svg>,
];

interface Step { title: Key; body: Key; server?: true; check?: true }
const STEPS: Step[] = [
  { title: 'settingsMail.ms.step1Title', body: 'settingsMail.ms.step1' },
  { title: 'settingsMail.ms.step2Title', body: 'settingsMail.ms.step2' },
  { title: 'settingsMail.ms.step3Title', body: 'settingsMail.ms.step3' },
  { title: 'settingsMail.ms.step4Title', body: 'settingsMail.ms.step4' },
  { title: 'settingsMail.ms.step5Title', body: 'settingsMail.ms.step5' },
  { title: 'settingsMail.ms.step6Title', body: 'settingsMail.ms.step6', check: true },
  { title: 'settingsMail.ms.step7Title', body: 'settingsMail.ms.step7', server: true },
  { title: 'settingsMail.ms.step8Title', body: 'settingsMail.ms.step8' },
];

/**
 * «Cómo preparar tu aplicación en Microsoft»: the person registers their own application (Battuta
 * does not register one for everybody: issues 8 and 180). Checked against Microsoft's documentation; the
 * steps that need a real organisation to confirm say so.
 */
export function MicrosoftGuide({ server, open, adminLink }: { server: boolean; open: boolean; adminLink?: (() => void) | undefined }): preact.JSX.Element {
  const tr = t.value;
  const steps = STEPS.filter((s) => !s.server || server);
  return (
    <details class="mst-guide" open={open}>
      <summary>{tr('settingsMail.ms.guideTitle')}</summary>
      <p class="meta">{tr('settingsMail.ms.guideNote')}</p>
      <ol class="mst-steps">
        {steps.map((s) => (
          <li key={s.title}>
            <div class="mst-step-text">
              <strong>{tr(s.title)}</strong>
              <span>{tr(server && s.title === 'settingsMail.ms.step4Title' ? 'settingsMail.ms.step4Server' : s.body)}</span>
              {s.check ? <span class="mst-tocheck">{tr('settingsMail.ms.toCheck')}</span> : null}
              {s.title === 'settingsMail.ms.step8Title' && adminLink ? <span><Button size="sm" onClick={adminLink}>{tr('settingsMail.ms.copyAdmin')}</Button></span> : null}
            </div>
            <span class="mst-sketch" aria-hidden="true">{SKETCHES[STEPS.indexOf(s)]}</span>
          </li>
        ))}
      </ol>
      <div class="mst-note is-warn"><strong>{tr('settingsMail.ms.sendTitle')}</strong><span>{tr('settingsMail.ms.send')}</span></div>
    </details>
  );
}
