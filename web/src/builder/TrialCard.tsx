import { useEffect, useRef, useState } from 'preact/hooks';
import { bringIntoView, trialBrought, trialsStartedHere, TRIAL_CARD_ATTR } from './trial-sight.ts';
import { t, appState, now } from '../store.ts';
import { chats, loadChat, sessionById, showChat } from '../sessions.ts';
import { ChatView } from '../components/chat/index.ts';
import { AskCard } from '../components/AskCard.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { Button, StatusBadge } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { showToast } from '../toast.ts';
import { ago } from '../format.ts';
import type { BuilderTrialView } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { argsRuleOf } from '../../../src/shared/command-rule.ts';
import { technicalOn } from '../modules.ts';
import { rulePlain } from '../screens/SettingsModels.tsx';

/** A script trial's log, as the server gives its end. */
type TrialLog = { text: string; truncated: boolean };

/** The words of a trial's state. */
const statusKey = (status: BuilderTrialView['status']): Key => {
  switch (status) {
    case 'running': return 'builder.trial.running';
    case 'asked': return 'builder.trial.asked';
    case 'ok': return 'builder.trial.ok';
    case 'failed': return 'builder.trial.failed';
    case 'denied': return 'builder.trial.denied';
    case 'interrupted': return 'builder.trial.interrupted';
    case 'cancelled': return 'builder.trial.cancelled';
  }
};

/** A trial's words: a failed one whose model declined to answer says so, never a bare «falló». */
const trialKey = (trial: BuilderTrialView): Key => (trial.status === 'failed' && trial.error === 'refused' ? 'builder.trial.refused' : statusKey(trial.status));

/**
 * The orders a trial was allowed once, offered as rules when it ends: the person's own click, one by
 * one, and the rule's text is the server's (its card's), never something this page writes.
 */
function TrialRulesOffer({ trial, onChanged }: { trial: BuilderTrialView; onChanged?: () => void }) {
  const tr = t.value;
  const sessionId = trial.sessionId;
  const rules = trial.rules ?? [];
  if (!sessionId || !rules.some((r) => !r.saved)) return null;
  const save = async (ruleId: string, kind: 'exact' | 'args'): Promise<void> => {
    try {
      const r = await api.automationSaveTrialRule(sessionId, trial.id, { ruleId, kind });
      showToast(tr('builder.trial.ruleSaved'), async () => { await api.removeRule(r.ruleId); onChanged?.(); });
      onChanged?.();
    } catch {
      showToast(tr('builder.trial.ruleFailed'), undefined, { alert: true });
    }
  };
  return (
    <div class="builder-trial-rules">
      <p class="meta">{tr('builder.trial.rulesTitle')}</p>
      <p class="meta">{tr('builder.trial.rulesLead')}</p>
      <ul>
        {rules.map((r) => {
          // Without the development tools, a rule is said in plain words, as in Settings › Permissions.
          const shown = technicalOn() ? r.rule : rulePlain(r.rule);
          return (
            <li key={r.id}>
              <span class={technicalOn() ? 'mono grow' : 'grow'}>{shown}</span>
              {r.saved ? <span class="meta">{tr('builder.trial.ruleAlready')}</span> : (
                <>
                  <Button size="sm" ariaLabel={tr('builder.trial.saveRuleLabel', { rule: shown })} onClick={() => void save(r.id, 'exact')}>{tr('builder.trial.saveRule')}</Button>
                  {argsRuleOf(r.rule) && <Button size="sm" variant="link" ariaLabel={tr('builder.trial.saveRuleArgsLabel', { rule: shown })} onClick={() => void save(r.id, 'args')}>{tr('builder.trial.saveRuleArgs')}</Button>}
                </>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/**
 * A clean trial of the builder's draft (spec 6, C3): its state, its permissions answered here, what
 * it said and left, what it did (read only), and «Cancelar». A trial that went fine sends nothing to
 * the chat; the card is where its result is read.
 */
interface TrialCardProps {
  trial: BuilderTrialView;
  onChanged?: () => void;
  /** «Cancelar»: the session's automation route for this trial. */
  onCancel: () => unknown;
  /** «Ver el registro» of a script's trial: its log's end, read from the server. */
  onLog?(): Promise<TrialLog>;
  /**
   * A session's narrow panel: a flat section «Prueba» like the panel's others, its state on the right,
   * «Cancelar» a small button and what it does (or did) a link.
   */
  compact?: boolean;
}

/**
 * A script's trial (it has no session): its exit code and how long it took, and its log on demand.
 */
function ScriptResult({ trial, onLog }: { trial: BuilderTrialView; onLog?: TrialCardProps['onLog'] }) {
  const tr = t.value;
  const [log, setLog] = useState<TrialLog | null>(null);
  const [open, setOpen] = useState(false);
  const live = trial.status === 'running' || trial.status === 'asked';
  const toggle = async () => {
    if (open) { setOpen(false); return; }
    if (!onLog) return;
    try { setLog(await onLog()); setOpen(true); } catch { showToast(tr('builder.trial.logGone')); }
  };
  const seconds = trial.durationMs !== undefined ? Math.max(1, Math.round(trial.durationMs / 1000)) : null;
  return (
    <>
      {!live && trial.exitCode !== undefined && (
        <p class="meta">{trial.error === 'timeout' ? tr('builder.trial.scriptTimeout')
          : trial.exitCode === null ? tr('builder.trial.scriptStopped')
          : tr('builder.trial.scriptExit', { code: trial.exitCode, seconds: seconds ?? 0 })}</p>
      )}
      {!live && onLog && (
        <Button variant="link" ariaExpanded={open} ariaControls={`builder-trial-log-${trial.id}`} onClick={() => void toggle()}>
          {tr(open ? 'builder.trial.hideLog' : 'builder.trial.seeLog')}
        </Button>
      )}
      {open && log && (
        <pre class="builder-trial-log" id={`builder-trial-log-${trial.id}`} tabIndex={0}>{log.truncated ? `…\n${log.text}` : log.text}</pre>
      )}
    </>
  );
}

export function TrialCard({ trial, onChanged, onCancel, onLog, compact = false }: TrialCardProps) {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const [open, setOpen] = useState(false);
  const [canceling, setCanceling] = useState(false);
  const session = trial.sessionId ? sessionById(trial.sessionId) ?? null : null;
  useEffect(() => {
    if (!trial.sessionId) return;
    // On screen: a refresh (reconnect, restart) fetches the trial's chat again.
    const hide = showChat(trial.sessionId);
    void loadChat(trial.sessionId).catch(() => {});
    return hide;
  }, [trial.sessionId]);
  const live = trial.status === 'running' || trial.status === 'asked';
  const files = trial.files ?? [];
  // The card comes into view when its trial was just started from this page, and for each permission
  // asked while it is drawn. What is there when it is drawn (a reload, another device, the tab opened
  // again) does not move the screen.
  const card = useRef<HTMLElement>(null);
  const askIds = (session?.asks ?? []).map((a) => a.id);
  const asksKey = askIds.join(' ');
  const seenAsks = useRef<Set<string> | null>(null);
  const startedHere = live && trialsStartedHere.value.has(trial.id);
  useEffect(() => {
    // The permissions already waiting count as seen once the trial's session is known (it may come
    // after the card on a reload).
    let asked: string[] = [];
    if (session && seenAsks.current === null) seenAsks.current = new Set(askIds);
    else if (seenAsks.current) {
      asked = askIds.filter((a) => !seenAsks.current!.has(a));
      for (const a of asked) seenAsks.current.add(a);
    }
    if (!startedHere && !asked.length) return;
    if (startedHere) trialBrought(trial.id);
    bringIntoView(card.current);
  }, [trial.id, startedHere, asksKey, !!session]);
  const sight = { ref: card, tabIndex: -1, ...(trial.sessionId ? { [TRIAL_CARD_ATTR]: trial.sessionId } : {}) };
  const cancel = async () => {
    setCanceling(true);
    try {
      await onCancel();
      onChanged?.();
    } catch (e) {
      const code = e instanceof ApiError ? e.message : '';
      showToast(code === 'trial-ending' ? tr('builder.trial.ending') : code === 'not-found' ? tr('builder.trial.gone') : tr('files.failed', { detail: code || (e instanceof Error ? e.message : '') }));
    } finally { setCanceling(false); }
  };
  const trialTone = trial.status === 'ok' ? 'green' : trial.status === 'failed' || trial.status === 'denied' ? 'amber' : 'neutral';
  if (compact) {
    return (
      <section class="automate-trial" aria-labelledby={`builder-trial-${trial.id}`} {...sight}>
        <div class="ctx-title">
          <h2 class="h2" id={`builder-trial-${trial.id}`}>{tr('builder.trial.section')}</h2>
          {!live && trial.endedAt && <span class="meta">{ago(lang, trial.endedAt, now.value)}</span>}
          <StatusBadge role="status" tone={trialTone}>{tr(trialKey(trial))}</StatusBadge>
        </div>
        <p class="meta">{tr('builder.trial.lead')}</p>
        {trial.withoutSettings && <p class="meta">{tr('builder.trial.withoutSettings')}</p>}
        {!live && trial.error === 'asked-timeout' && <p class="meta">{tr('builder.trial.timeout')}</p>}
        {session && session.asks.map((ask) => (
          <AskCard key={ask.id} sessionId={session.id} cwd={trial.cwd} ask={ask} onDone={() => onChanged?.()} />
        ))}
        {!live && (trial.status === 'failed' || trial.status === 'denied' || trial.status === 'interrupted') && <p class="meta">{tr('builder.trial.told')}</p>}
        {trial.said && <p class="builder-trial-said">{trial.said}</p>}
        {files.length > 0 && <p class="meta">{tr('builder.trial.wrote', { files: files.map((f) => f.path).join(', ') })}</p>}
        {!live && <TrialRulesOffer trial={trial} onChanged={onChanged} />}
        {trial.kind === 'script' && <ScriptResult trial={trial} onLog={onLog} />}
        {(live || trial.sessionId) && (
          <div class="automate-trial-actions">
            {trial.sessionId && (
              <Button variant="link" ariaExpanded={open} ariaControls={`builder-trial-chat-${trial.id}`} onClick={() => setOpen(!open)}>
                {tr(open ? 'builder.trial.hideAll' : live ? 'builder.trial.seeLive' : 'builder.trial.seeDone')}
              </Button>
            )}
            <span class="spacer" />
            {live && <Button size="sm" ariaLabel={tr('builder.trial.cancel')} disabled={canceling} onClick={() => void cancel()}>{tr('builder.trial.cancelShort')}</Button>}
          </div>
        )}
        {open && trial.sessionId && (
          <div class="builder-trial-chat" id={`builder-trial-chat-${trial.id}`}>
            <ChatView items={chats.value[trial.sessionId] ?? []} cwd={trial.cwd} projectPath={session?.projectPath ?? trial.cwd}
              sessionId={trial.sessionId} asks={session?.asks ?? []} asksElsewhere model={null} provider={session?.provider ?? undefined} onAnswered={() => onChanged?.()} />
          </div>
        )}
      </section>
    );
  }
  return (
    <section class={`panel builder-trial ${live ? 'live' : ''}`} aria-labelledby={`builder-trial-${trial.id}`} {...sight}>
      <header class="builder-trial-head">
        <strong id={`builder-trial-${trial.id}`}><DesignIcon name="play" size={14} /> {tr('builder.trial.title')}</strong>
        <StatusBadge role="status" tone={trialTone}>{tr(trialKey(trial))}</StatusBadge>
        <span class="meta">{live ? '' : trial.endedAt ? ago(lang, trial.endedAt, now.value) : ''}</span>
        <span class="spacer" />
        {live && <Button variant="ghost" disabled={canceling} onClick={() => void cancel()}>{tr('builder.trial.cancel')}</Button>}
      </header>
      <p class="meta">{tr('builder.trial.lead')}</p>
      {trial.withoutSettings && <p class="meta">{tr('builder.trial.withoutSettings')}</p>}
      {!live && trial.error === 'asked-timeout' && <p class="meta">{tr('builder.trial.timeout')}</p>}
      {session && session.asks.map((ask) => (
        <AskCard key={ask.id} sessionId={session.id} cwd={trial.cwd} ask={ask} onDone={() => onChanged?.()} />
      ))}
      {!live && (trial.status === 'failed' || trial.status === 'denied' || trial.status === 'interrupted') && <p class="meta">{tr('builder.trial.told')}</p>}
      {trial.said && <p class="builder-trial-said">{trial.said}</p>}
      {files.length > 0 && <p class="meta">{tr('builder.trial.wrote', { files: files.map((f) => f.path).join(', ') })}</p>}
      {!live && <TrialRulesOffer trial={trial} onChanged={onChanged} />}
      {trial.kind === 'script' && <ScriptResult trial={trial} onLog={onLog} />}
      {trial.sessionId && (
        <Button variant="ghost" ariaExpanded={open} ariaControls={`builder-trial-chat-${trial.id}`} onClick={() => setOpen(!open)}>
          {tr(open ? 'builder.trial.hideAll' : 'builder.trial.seeAll')}
        </Button>
      )}
      {open && trial.sessionId && (
        <div class="builder-trial-chat" id={`builder-trial-chat-${trial.id}`}>
          <ChatView items={chats.value[trial.sessionId] ?? []} cwd={trial.cwd} projectPath={session?.projectPath ?? trial.cwd}
            sessionId={trial.sessionId} asks={session?.asks ?? []} asksElsewhere model={null} provider={session?.provider ?? undefined} onAnswered={() => onChanged?.()} />
        </div>
      )}
    </section>
  );
}
