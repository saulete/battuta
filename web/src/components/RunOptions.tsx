import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { t, appState } from '../store.ts';
import { AssistantPill, Pill } from './Pill.tsx';
import { ModelMenu, ModeMenu, EffortPicker, modelButtonLabel } from './ModelPicker.tsx';
import { ModelText } from './ModelText.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { choiceOf, defaultFor, defaults, effortToSend, labelOf, modesFor, MODE_ICON, type ModelChoice } from '../models.ts';
import { ASSISTANT_NAMES, type AssistantId } from '../../../src/shared/assistants.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';

/** Which of the row's menus is open (the caller may add its own, such as Recetas' «Dónde»). */
export type RunMenu = 'assistant' | 'model' | 'mode';

/** What a run starts with before the person touches anything. */
export interface RunStart { assistant: AssistantId; model: string | null; effort: string | null; ultracode?: boolean; mode: string }

/**
 * A mode that may go with this model: «Plan» never in a trial (nobody would approve it), «Auto»
 * only with a model that takes it, «Saltarse los permisos» only while Ajustes allows it; else Manual.
 */
export function modeAllowed(mode: string, choice: ModelChoice | null, trial: boolean): string {
  if (trial && mode === 'plan') return 'default';
  return modesFor(!!choice?.auto, defaults.value.allowBypass).includes(mode) ? mode : 'default';
}

/**
 * The choices of a session started from a recipe or a skill, one rule for Recetas' launch and a
 * trial in «Automatizar»: its assistant, model, effort and permissions. They follow `start` until the
 * person touches one. Another assistant starts with its usual model (`defaultFor`); a model or an
 * assistant changed keeps the mode only if it still may go with it, and «Saltarse los permisos»
 * turned off in Ajustes falls to Manual: what is kept is what is shown and sent, so nothing comes
 * back by itself. An assistant that is not ready here stays chosen and is said, never swapped.
 */
export function useRunOptions(start: RunStart, o: { trial?: boolean; both?: boolean } = {}) {
  const trial = !!o.trial;
  const [assistant, setAssistant] = useState<AssistantId>(start.assistant);
  const [model, setModel] = useState<string | null>(start.model);
  const [effort, setEffort] = useState<string | null>(start.effort);
  const [ultracode, setUltracode] = useState<boolean>(!!start.ultracode);
  const [mode, setModeRaw] = useState<string>(start.mode);
  const picked = useRef(false);
  const key = `${start.assistant}|${start.model ?? ''}|${start.effort ?? ''}|${start.ultracode ? 1 : 0}|${start.mode}`;
  const lastKey = useRef(key);
  useEffect(() => {
    if (lastKey.current === key) return;
    lastKey.current = key;
    if (picked.current) return;
    setAssistant(start.assistant); setModel(start.model); setEffort(start.effort); setUltracode(!!start.ultracode); setModeRaw(start.mode);
  }, [key]);
  const allowBypass = defaults.value.allowBypass;
  // «Saltarse los permisos» turned off in Ajustes: kept as Manual, so it does not come back on.
  useEffect(() => { if (!allowBypass && mode === 'bypassPermissions') setModeRaw('default'); }, [allowBypass]);
  const choice = choiceOf(model, assistant);
  const ready = appState.value?.ready ?? [];
  const isReady = ready.includes(assistant);
  const touch = () => { picked.current = true; };
  return {
    assistant, model, ultracode, choice,
    /** The level that is sent: the one chosen, if the model takes it. */
    effort: effortToSend(choice, effort, assistant),
    /** The mode that is sent: the one chosen, if it may go with this model and Ajustes. */
    mode: modeAllowed(mode, choice, trial),
    ready: isReady,
    /** The assistant pill: where more than one is ready, or where the chosen or the starting one is not (to change it). */
    showAssistant: (o.both ?? ready.length > 1) || !isReady || !ready.includes(start.assistant),
    pickAssistant: (a: AssistantId) => {
      touch();
      const usual = defaultFor(a);
      setAssistant(a); setModel(usual.model); setEffort(usual.effort); setUltracode(usual.ultracode);
      setModeRaw(modeAllowed(mode, choiceOf(usual.model, a), trial));
    },
    pickModel: (ref: string | null) => {
      touch();
      setModel(ref);
      setModeRaw(modeAllowed(mode, choiceOf(ref, assistant), trial));
    },
    setEffort: (x: string | null) => { touch(); setEffort(x); },
    setUltracode: (on: boolean) => { touch(); setUltracode(on); },
    setMode: (m: string) => { touch(); setModeRaw(m); },
  };
}
export type RunOptionsState = ReturnType<typeof useRunOptions>;

/**
 * How a session started from a recipe or a skill runs: its assistant, its model with the effort,
 * and its permissions. One row for Recetas' launch and for a recipe's or skill's trial in
 * «Automatizar». A trial (`trial`) has no Plan and no ultracode. «Saltarse los permisos» only where
 * Ajustes allows it, and «Auto» only with a model that takes it (`ModeMenu`). The caller keeps the
 * open menu, so its own pills share it.
 */
export function RunOptions({ run, labelId, noteId, trial, menu, onMenu, children }: {
  run: RunOptionsState;
  /** The id of the assistant pill's button. */
  labelId: string;
  /** The id of the «not ready» note, so the action it holds back can name it (aria-describedby). */
  noteId?: string;
  trial?: boolean;
  menu: string | null; onMenu: (m: RunMenu | null) => void;
  children?: ComponentChildren;
}) {
  const tr = t.value;
  const toggle = (m: RunMenu) => (open: boolean) => onMenu(open ? m : null);
  const a = run.assistant;
  return (
    <>
      <div class="proposal-pills">
        {run.showAssistant && <AssistantPill value={a} open={menu === 'assistant'} onToggle={toggle('assistant')} labelId={labelId} onPick={(x) => { run.pickAssistant(x); onMenu(null); }} />}
        <Pill label={<ModelText text={modelButtonLabel(run.model, labelOf(run.model), run.effort, a)} />} menuCls="model-menu" open={menu === 'model'} onToggle={toggle('model')}>
          <ModelMenu value={run.model} assistant={a} onPick={(ref) => { run.pickModel(ref); onMenu(null); }} onAssistantChooses={() => { run.pickModel(null); onMenu(null); }}
            effort={trial
              ? <EffortPicker routine choice={run.choice} assistant={a} effort={run.effort} onEffort={run.setEffort} />
              : <EffortPicker choice={run.choice} assistant={a} effort={run.effort} ultracode={run.ultracode} onEffort={run.setEffort} onUltracode={run.setUltracode} />} />
        </Pill>
        <Pill label={<><DesignIcon name={MODE_ICON[run.mode] ?? 'hand'} size={14} />{tr(`modes.${run.mode}` as Key)}</>} cls={run.mode === 'bypassPermissions' ? 'danger' : undefined} menuCls="mode-menu" open={menu === 'mode'} onToggle={toggle('mode')}>
          <ModeMenu assistant={a} mode={run.mode} choice={run.choice} {...(trial ? { trial: true } : {})} onMode={(m) => { run.setMode(m); onMenu(null); }} />
        </Pill>
        {children}
      </div>
      {/* Why what this row holds back cannot go: the chosen assistant not ready, or none ready at all. */}
      {!run.ready && appState.value?.ready && (
        <p class="meta automate-note" role="status" {...(noteId ? { id: noteId } : {})}>
          {appState.value.ready.length > 0 ? tr('runOptions.unready', { assistant: ASSISTANT_NAMES[a] }) : tr('runOptions.none')}
        </p>
      )}
    </>
  );
}
