import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { SessionSummary } from '../../../../src/shared/api.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { CLAUDE } from '../../../../src/shared/models.ts';
import { api, ApiError } from '../../api.ts';
import { can } from '../../assistants.ts';
import { automationFormOf, lockAutomation, unlockAutomation, armAutomation } from '../../automation.ts';
import { drafts, saveDraftLater } from '../../catalog.ts';
import { choiceOf, defaults, effortToSend, lastModel, nextMode, providerList } from '../../models.ts';
import { commandsTick } from '../../library.ts';
import { when } from '../../routines.ts';
import { chats } from '../../sessions.ts';
import { appState, t } from '../../store.ts';
import { showToast } from '../../toast.ts';
import { limitReached } from '../../usage.ts';
import { withAttachedPaths } from '../Attachments.tsx';
import { EngineSelectors } from '../EngineSelectors.tsx';
import { Button, useMedia } from '../../design/primitives.tsx';
import { NARROW_QUERY } from '../../design/layout.ts';
import { ComposerFrame } from './ComposerFrame.tsx';
import { ComposerOff } from './ComposerOff.tsx';
import { SendWhen } from './SendWhen.tsx';
import { laterFor, switchWaitsOnTasks, wroteIn } from './session-state.ts';
import { useComposerInput } from './useComposerInput.ts';
import { useKeyboardViewport } from './useKeyboardViewport.ts';
import { useTurnEndedMode } from './useTurnEndedMode.ts';
import { savedAssistant } from '../../../../src/shared/assistants.ts';
import { shownUserText } from '../../../../src/shared/builder-text.ts';
import { hidesData } from '../chat/chat-shared.ts';
import { limitsRefusal } from '../../limits-refusal.ts';
import { useAppComposer } from '../../app-kit/plugs.ts';

const providerName = (id: string) =>
  id === CLAUDE ? 'Claude' : providerList.value.find((p) => p.id === id)?.name ?? id;

/** «Programar un mensaje…»: the box's frame owns it while the phone's «+» sheet is closed. */
const setLaterOpen = (open: (() => void) | null) => {
  laterFor.open = open;
};

/** The context in use: its sentence for a screen reader and its tooltip; in the «+», also its name. */
function ContextMeter({ ctx, hint, named = false }: { ctx: { used: number; max: number; percent: number }; hint: string; named?: boolean }): VNode {
  const tr = t.value;
  const short = tr('context.composerMeterShort', { n: ctx.percent });
  return (
    <span
      class={`bt-ctx-meter ds-meta ds-num${named ? ' bt-more-context' : ''}`}
      data-tip={hint}
      role="img"
      aria-label={`${named ? `${tr('context.context')}: ` : ''}${short} · ${hint}`}
    >
      <span class={`bt-ctx-bar${ctx.percent >= 80 ? ' is-high' : ''}`} aria-hidden="true">
        <span style={{ width: `${Math.min(100, ctx.percent)}%` }} />
      </span>
      <span>{named ? `${tr('context.context')}: ${short}` : short}</span>
    </span>
  );
}

function useContextUsage(session: SessionSummary): { used: number; max: number; percent: number } | null {
  const [ctx, setCtx] = useState<{ used: number; max: number; percent: number } | null>(null);
  const lastId = useRef<string | null>(null);
  const canRead = can(session, 'contextUsage') && session.status === 'open';
  const active = session.state === 'idle' || session.state === 'requires_action';

  useEffect(() => {
    if (!canRead) {
      lastId.current = session.id;
      setCtx(null);
      return;
    }
    if (lastId.current !== session.id) {
      lastId.current = session.id;
      setCtx(null);
    }
    if (!active) return;
    let live = true;
    void api.context(session.id).then((r) => {
      if (live && r.context) setCtx(r.context);
    }, () => {});
    return () => { live = false; };
  }, [session.id, session.state, session.updatedAt, canRead, active]);

  return canRead ? ctx : null;
}

export interface SessionComposerProps {
  session: SessionSummary;
  splitNarrow: boolean;
  onSent?: () => void;
  /** A read-only reason that overrides the one read from the session. */
  readOnly?: string | null;
}

/** The box in its session mode: Detener and «Cuándo» while it works, the context, and Enviar. */
export function SessionComposer(props: SessionComposerProps): VNode {
  const { session, readOnly } = props;
  const tr = t.value;
  const reason =
    readOnly !== undefined
      ? readOnly
      : session.state === 'orphan'
        ? tr('session.phOrphan')
        : session.alsoOutside
          ? tr('session.phAlsoOutside')
          : null;
  if (reason) {
    return (
      <ComposerOff
        placeholder={reason}
        reason={tr('tabs.readOnly', { reason: tr(session.state === 'orphan' ? 'tabs.roOrphan' : 'tabs.roAlsoOutside') })}
      />
    );
  }
  return <LiveSessionComposer {...props} />;
}

function LiveSessionComposer({ session, splitNarrow, onSent }: SessionComposerProps): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  // A phone, not a narrow window on a computer: the box keeps the text and «Enviar» only. Both
  // queries are always read: a hook cannot be skipped when the window crosses the phone's width.
  const narrow = useMedia(NARROW_QUERY);
  const coarse = useMedia('(pointer: coarse)');
  const touchBar = narrow && coarse;
  useKeyboardViewport(touchBar);

  const [text, setTextState] = useState(() => drafts.value[session.id] ?? '');
  const [mode, setMode] = useState<'now' | 'after'>('now');
  const [failed, setFailed] = useState<string | null>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);

  // Optimistic local state keeps the selectors quick while the server takes the change.
  const [modelRef, setModelRef] = useState<string | null>(session.modelRef);
  const [effort, setEffort] = useState<string | null>(session.effort);
  const [ultracode, setUltracode] = useState<boolean>(session.ultracode);
  const [permissionMode, setPermissionMode] = useState<string>(session.permissionMode);

  const lastSaved = useRef<string>(drafts.value[session.id] ?? '');
  const prevSessionId = useRef<string>(session.id);

  const setText = (value: string) => {
    setTextState(value);
    saveDraftLater(session.id, value, (sent) => {
      lastSaved.current = sent;
    });
  };

  const running = session.state === 'running' && session.asks.length === 0;
  // The turn is alive while it runs, while it waits for an answer and while it starts: a permission in
  // the middle is a pause of the same turn, not its end.
  const turnAlive = session.state === 'starting' || session.state === 'running' || session.state === 'requires_action';
  useTurnEndedMode(turnAlive, session.lastTurnAt, () => setMode('now'));
  const closed = session.status !== 'open';
  const assistant = savedAssistant(session.assistant);
  const choice = choiceOf(modelRef, assistant);

  const sentBefore = (chats.value[session.id] ?? [])
    .filter((i) => i.kind === 'user' && i.origin === 'human')
    .map((i) => (hidesData(session.id) ? shownUserText((i as { text: string }).text) : (i as { text: string }).text))
    .filter((x) => x.trim());

  const handlePermission = (nextPerm: string) => {
    setPermissionMode(nextPerm);
    void api.setMode(session.id, nextPerm).then(
      () => showToast(tr(closed ? 'session.modeWhenOpen' : 'session.modeNow', { mode: tr(`modes.${nextPerm}` as Key) })),
      () => {
        setPermissionMode(session.permissionMode);
        showToast(tr('files.failed', { detail: '' }));
      },
    );
  };

  // A session of an app's project: what the app adds to the box (its `@` names, its text, suggestions above).
  const own = useAppComposer(session);
  const input = useComposerInput(
    {
      key: session.id,
      version: commandsTick.value,
      commands: () => api.commands(session.id),
      mentions: (q, signal) => (own?.mentions ? own.mentions(q, signal, () => api.mentions(session.id, q, signal)) : api.mentions(session.id, q, signal)),
    },
    {
      text,
      setText,
      onEnter: () => void send(),
      onShiftTab: () => {
        handlePermission(nextMode(permissionMode, !!choice?.auto, defaults.value.allowBypass));
      },
      history: { sent: sentBefore, show: setTextState },
    },
  );

  useEffect(() => {
    if (prevSessionId.current !== session.id) {
      prevSessionId.current = session.id;
      const initial = drafts.value[session.id] ?? '';
      lastSaved.current = initial;
      setTextState(initial);
      setFiles([]);
      input.reset();
      setFailed(null);
      setSending(false);
      setMode('now');
    }
    setModelRef(session.modelRef);
    setEffort(session.effort);
    setUltracode(session.ultracode);
    setPermissionMode(session.permissionMode);
  }, [session.id, session.modelRef, session.effort, session.ultracode, session.permissionMode]);

  const serverDraft = drafts.value[session.id] ?? '';
  useEffect(() => {
    if (serverDraft !== lastSaved.current && serverDraft !== text) {
      lastSaved.current = serverDraft;
      setTextState(serverDraft);
    }
  }, [serverDraft]);

  const ctx = useContextUsage(session);
  const dest = running && mode === 'now' ? session.switchFrom ?? session.provider : session.provider;
  const limit = dest === 'claude' ? limitReached.value : null;
  const limitTime = limit?.resetsAt ? new Intl.DateTimeFormat(lang, { timeStyle: 'short' }).format(limit.resetsAt) : null;

  const withFiles = async (value: string): Promise<string> => {
    const paths: string[] = [];
    for (const f of files) paths.push((await api.attach(session.id, f)).path);
    return withAttachedPaths(value, paths);
  };

  const clear = () => {
    setText('');
    setFiles([]);
    input.reset();
  };

  const send = async () => {
    const value = text.trim();
    if (!value || sending) return;
    setSending(true);
    setFailed(null);
    const sendMode: 'now' | 'after' = running ? mode : 'now';
    try {
      const full = await withFiles(value);
      const kept = files;
      clear();
      wroteIn.add(session.id);
      armAutomation(session.id);
      const form = automationFormOf(session.id);
      const req = form
        ? (() => {
            if (!running || sendMode === 'now') lockAutomation(session.id, session.lastTurnAt);
            return api.sendMessageWithAutomation(session.id, full, sendMode, form);
          })()
        : api.sendMessage(session.id, full, sendMode);
      const got = await req.catch((e: unknown) => {
        wroteIn.delete(session.id);
        unlockAutomation(session.id);
        setTextState(full);
        setFiles(kept.length && full === value ? kept : []);
        throw e;
      });
      if (got && typeof got === 'object' && (got as { notSaved?: true }).notSaved) {
        showToast(tr('session.queuedNotSaved'));
      }
      onSent?.();
    } catch (e) {
      setFailed(
        e instanceof ApiError && e.message === 'stopping'
          ? 'stopping'
          : e instanceof Error && e.name === 'server-fields'
            ? null
            : e instanceof Error
              ? e.message
              : '',
      );
    } finally {
      setSending(false);
    }
  };

  const schedule = async (at: number) => {
    const value = text.trim();
    if (!value) {
      showToast(tr('later.writeFirst'));
      input.area.current?.focus();
      return;
    }
    try {
      const full = await withFiles(value);
      const scheduled = await api.schedule(session.id, full, at);
      clear();
      showToast(t.value('routines.schedule.done', { when: when(lang, at) }), async () => {
        await api.cancelScheduled(scheduled.id);
        setText(value);
      });
    } catch {
      setFailed('');
    }
  };

  const handleModel = (ref: string | null) => {
    if (!ref) return;
    setModelRef(ref);
    void api.setModel(session.id, ref).catch((e: unknown) => {
      setModelRef(session.modelRef);
      const refused = limitsRefusal(e);
      showToast(refused ?? tr('files.failed', { detail: '' }), undefined, refused ? { alert: true } : {});
    });
  };

  const handleEffortState = (nextEffort: string | null, nextUltra: boolean) => {
    setEffort(nextEffort);
    setUltracode(nextUltra);
    void api.setEffort(session.id, nextEffort, nextUltra).catch(() => {
      setEffort(session.effort);
      setUltracode(session.ultracode);
      showToast(tr('files.failed', { detail: '' }));
    });
  };

  const stopTurn = () => {
    void api.interrupt(session.id).then(
      () => showToast(tr('session.stopped')),
      () => showToast(tr('files.failed', { detail: '' })),
    );
  };

  // What changes with the state is said in the box, which moves nothing; the line of keys under it
  // keeps one height (a longer line there pushed the box up on every send).
  const placeholder = closed
    ? tr('session.phClosed', { name: session.name })
    : limitTime
      ? tr('session.phLimit', { name: session.name, time: limitTime })
      : running
        ? tr(mode === 'after' ? 'session.phBusyAfter' : 'session.phBusy', { name: session.name })
        : own?.placeholder?.(session.name) ?? tr('session.phOpen', { name: session.name });

  const effortOk = effortToSend(choice, effort, assistant);
  const liveModel = session.model ?? lastModel(chats.value[session.id]);

  const contextHint = ctx
    ? tr('session.contextHint', { used: ctx.used.toLocaleString(lang), max: ctx.max.toLocaleString(lang) })
    : '';

  const selectors = (
    <EngineSelectors
      assistant={assistant}
      model={modelRef}
      effort={effortOk}
      ultracode={ultracode}
      permissionMode={permissionMode}
      iconOnlyPerm={!touchBar}
      labelled={touchBar}
      inSession
      sessionId={session.id}
      liveModel={liveModel}
      liveProvider={session.provider}
      appliedEffort={modelRef === session.modelRef && effort === session.effort ? session.appliedEffort : undefined}
      popoverDir="up"
      onModel={handleModel}
      onEffort={(e) => handleEffortState(e, ultracode)}
      onUltracode={(u) => handleEffortState(effortOk, u)}
      onEffortState={handleEffortState}
      onPermission={handlePermission}
    />
  );

  return (
    <ComposerFrame
      input={input}
      text={text}
      placeholder={placeholder}
      rows={3}
      files={files}
      setFiles={setFiles}
      narrow={splitNarrow}
      touchBar={touchBar}
      foot={running ? tr('session.footBusy') : closed ? tr('session.footClosed') : tr('session.footIdle')}
      selectors={selectors}
      context={own?.context && !text ? own.context((next) => { setText(next); input.area.current?.focus(); }) ?? undefined : undefined}
      onLater={touchBar ? setLaterOpen : undefined}
      more={
        touchBar
          ? (close, startClock) => (
              <>
                {ctx ? <ContextMeter ctx={ctx} hint={contextHint} named /> : null}
                <SendWhen
                  key={`${session.id}-more`}
                  sessionId={session.id}
                  running={running}
                  mode={mode}
                  onMode={setMode}
                  onSchedule={(at) => {
                    close();
                    void schedule(at);
                  }}
                  focusBox={() => input.area.current?.focus()}
                  showName
                  startOpen={startClock}
                  registerLater={false}
                />
                {running ? (
                  <Button
                    variant="danger"
                    class="bt-more-row"
                    icon="stop"
                    onClick={() => {
                      close();
                      stopTurn();
                    }}
                  >
                    {tr('session.stop')}
                  </Button>
                ) : null}
              </>
            )
          : undefined
      }
      right={
        <>
          {!touchBar && running ? (
            <Button
              variant="danger"
              size="sm"
              icon="stop"
              class="bt-stop-btn"
              ariaLabel={tr('shell.stopTurn')}
              tip={tr('session.stop')}
              onClick={stopTurn}
            />
          ) : null}

          {!touchBar && ctx ? <ContextMeter ctx={ctx} hint={contextHint} /> : null}

          {!touchBar ? (
            <SendWhen
              key={session.id}
              sessionId={session.id}
              running={running}
              mode={mode}
              onMode={setMode}
              onSchedule={(at) => void schedule(at)}
              focusBox={() => input.area.current?.focus()}
            />
          ) : null}

          <Button
            variant="primary"
            size="sm"
            class="bt-send-btn"
            disabled={!text.trim() || sending}
            onClick={() => void send()}
          >
            {running && mode === 'after' ? tr('composer.enqueue') : tr('session.send')}
          </Button>
        </>
      }
      note={
        switchWaitsOnTasks(session) ? (
          <span class="ds-meta bt-composer-note">
            {tr('session.switchStillOld', { provider: providerName(session.switchFrom!) })}
          </span>
        ) : null
      }
      error={
        failed !== null ? (
          <p class="bt-composer-error" role="alert">
            {failed === 'stopping'
              ? tr('session.stoppingNew')
              : `${tr('session.sendFailed')}${failed ? ` · ${failed}` : ''}`}
          </p>
        ) : null
      }
    />
  );
}
