import { useRef } from 'preact/hooks';
import { signal } from '@preact/signals';
import { t, appState, go, now } from '../store.ts';
import { Button, Dialog } from '../design/primitives.tsx';
import { ago } from '../format.ts';
import { WaitCard, WaitBody } from './AskCard.tsx';
import { confirmUpdate, dismissRelease, notesIn, type ReleaseCard } from '../release.ts';

const lang = () => appState.value?.lang ?? 'es';

/** The version whose notes are open, and what had the focus before (it gets it back). */
const notesOf = signal<{ card: ReleaseCard; back: HTMLElement | null } | null>(null);
export const openReleaseNotes = (card: ReleaseCard) => {
  notesOf.value = { card, back: document.activeElement instanceof HTMLElement ? document.activeElement : null };
};

/**
 * «Ver novedades»: the signed notes as plain text (never HTML), scrolled when long, with the
 * version's page. Esc or «Cerrar» closes it and the focus goes back where it was.
 */
export function ReleaseNotesDialog() {
  const tr = t.value;
  const n = notesOf.value;
  const close = useRef<HTMLButtonElement>(null);
  const shut = () => { const was = notesOf.value; notesOf.value = null; was?.back?.focus(); };
  if (!n) return null;
  const text = notesIn(n.card.notes, lang());
  return (
    <Dialog
      class="rl-notes"
      title={tr('releaseCard.notesTitle', { version: n.card.version })}
      onClose={shut}
      initialFocus={() => close.current}
      actions={<>
        <a class="ds-btn" href={n.card.url} target="_blank" rel="noopener noreferrer">{tr('releaseCard.page')}</a>
        <Button ref={close} variant="primary" id="rl-notes-close" type="button" onClick={shut}>{tr('releaseCard.close')}</Button>
      </>}
    >
      <div class="rl-notes-text" tabIndex={0} role="region" aria-label={tr('releaseCard.notesTitle', { version: n.card.version })}>{text || tr('releaseCard.noNotes')}</div>
    </Dialog>
  );
}

type Nav = { dataCard?: string; selected?: boolean; onClick?: () => void };

/**
 * Te toca › Para ver: «Battuta 0.3.1 disponible». The app offers «Actualizar», a version that
 * needs its installer links its page, a container only says who can do it. Shown, never counted:
 * nobody's work waits on it. «Ocultar» takes it away for this person until a newer one.
 */
export function ReleaseTurnCard({ card, nav }: { card: ReleaseCard; nav: Nav }) {
  const tr = t.value;
  const at = Date.parse(card.date);
  const kind = tr('releaseCard.kind');
  const when = Number.isFinite(at) ? ago(lang(), at, now.value) : '';
  const phrase = card.phase === 'downloading' ? tr('release.downloading', { version: card.version })
    : card.phase === 'waiting' ? tr('releaseCard.waiting', { version: card.version })
    : card.phase === 'restarting' ? tr('release.restarting', { version: card.version })
    : card.canUpdate ? tr('release.canUpdate')
    // Not this Battuta's to update (served to others, a notice only): whoever runs it does.
    : tr(card.action === 'installer' ? 'releaseCard.needsInstaller' : 'release.askAdmin');
  const stop = (f: () => void) => (e: Event) => { e.stopPropagation(); f(); };
  return (
    <WaitCard {...nav} icon="sparkles" tone="accent" title={<span>{tr('releaseCard.title', { version: card.version })}</span>}
      meta={when ? `${kind} · ${when}` : kind} phone={{ kind, project: '', when }} phrase={phrase}>
      <WaitBody>
        <div class="actions">
          {card.canUpdate && <Button variant="primary" type="button" onClick={stop(() => void confirmUpdate(card))}>{tr('release.updateTo', { version: card.version })}</Button>}
          {card.action === 'installer' && card.phase === 'idle' && <a class="ds-btn ds-btn--primary" href={card.url} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()}>{tr('releaseCard.installer')}</a>}
          {card.phase !== 'idle' && <Button variant="primary" type="button" onClick={stop(() => go('settings'))}>{tr('releaseCard.inSettings')}</Button>}
          <Button type="button" ariaHaspopup="dialog" onClick={stop(() => openReleaseNotes(card))}>{tr('release.notes')}</Button>
          {card.phase === 'idle' && <Button variant="ghost" type="button" onClick={stop(() => void dismissRelease(card.version))}>{tr('releaseCard.hide')}</Button>}
        </div>
      </WaitBody>
    </WaitCard>
  );
}
