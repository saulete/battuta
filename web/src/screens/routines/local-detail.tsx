import { useEffect, useRef, useState } from 'preact/hooks';
import { t, appState, go, routeQuery } from '../../store.ts';
import { ApiError, api } from '../../api.ts';
import { projectName } from '../../sessions.ts';
import { launchRoutine, focusedRun } from '../../routines.ts';
import { AutomateCanvas, canvasAddress, canvasTabOf, type CanvasTab } from '../automate-canvas.tsx';
import { LocalRuns } from './runs.tsx';
import { RoutineSettings } from './settings/index.ts';
import { FlowWhat } from './flow-what.tsx';
import { showToast } from '../../toast.ts';
import { ActionMenu, Button, TypeLabel, type ActionMenuItem } from '../../design/primitives.tsx';
import type { RoutineView } from '../../../../src/shared/api.ts';
import { assistantOff } from '../../assistants.ts';
import { choiceOf, effortToSend } from '../../models.ts';
import { ModelMenu } from '../../components/ModelPicker.tsx';
import { Pill } from '../../components/Pill.tsx';
import { isOn } from '../../modules.ts';
import { ConfirmBox } from './parts.tsx';
import { ToStepsDialog } from '../../components/ToStepsDialog.tsx';
import { FlowAskDialog } from '../../components/FlowAskDialog.tsx';

/** The reason a change from the page could not be saved, in one line. */
const failed = () => showToast(t.value('files.failed', { detail: '' }));

/**
 * A routine's tabs: a flow's «Qué hace» (its steps as a list or a drawing), its runs, then Ajustes.
 * The drawing was a tab of its own: an old address with `tab=drawing` opens «Qué hace» on it.
 */
const tabsOf = (r: RoutineView): CanvasTab[] => r.kind === 'flow' ? ['what', 'runs', 'settings'] : ['runs', 'settings'];


export function LocalDetail({ r }: { r: RoutineView }) {
  // «Usar OpenCode»: its model chosen in a menu of OpenCode's own; the old pair comes back with «Deshacer».
  const [moving, setMoving] = useState(false);
  const moveTo = (model: string | null) => {
    setMoving(false);
    const before = { assistant: r.assistant ?? null, model: r.model ?? null, effort: r.effort ?? null };
    // Its effort stays when the model takes any (OpenCode's engine translates it); the server
    // translates it too, or refuses it for a model it knows takes none, which is said.
    void api.updateRoutine(r.id, { assistant: 'opencode', model, effort: effortToSend(model ? choiceOf(model, 'opencode') : null, r.effort, 'opencode') })
      .then(() => showToast(tr('routines.usingOpencode'), async () => { await api.updateRoutine(r.id, before); }),
        (e: unknown) => (String((e as Error)?.message ?? '').includes('effort-unavailable') ? showToast(tr('effortPicker.unavailable')) : failed()));
  };
  const tr = t.value;
  const [removing, setRemoving] = useState(false);
  const [toSteps, setToSteps] = useState(false);
  const [improving, setImproving] = useState(false);
  const [editing, setEditing] = useState(false);
  // Cases waiting for the person: the server refuses the delete until the page says how many it saw.
  const [waiting, setWaiting] = useState<number | null>(null);
  // Off while its request goes: a double click does not launch twice.
  const [launching, setLaunching] = useState(false);
  const run = async () => { setLaunching(true); try { await launchRoutine(r); } finally { setLaunching(false); } };
  const remove = async () => {
    setRemoving(false);
    try {
      const done = await api.removeRoutine(r.id);
      showToast(tr(done?.closed ? 'routines.removedCards' : 'routines.removed', { n: done?.closed ?? 0 }), async () => { await api.restoreRoutine(r.id); });
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.message === 'cards-waiting') {
        setWaiting((e.body as { waiting?: number } | null)?.waiting ?? 0);
        return;
      }
      failed();
    }
  };
  const removeAnyway = async () => {
    const n = waiting;
    setWaiting(null);
    if (n === null) return;
    try {
      const done = await api.removeRoutine(r.id, n);
      showToast(tr(done?.closed ? 'routines.removedCards' : 'routines.removed', { n: done?.closed ?? 0 }), async () => { await api.restoreRoutine(r.id); });
    } catch (e) {
      // Another tab decided a card (or a run left another): the count changed, and it is said again.
      if (e instanceof ApiError && e.status === 409 && e.message === 'cards-waiting') {
        setWaiting((e.body as { waiting?: number } | null)?.waiting ?? 0);
        return;
      }
      failed();
    }
  };
  // A run opened from the calendar: its routine opens once on the runs tab, where it is.
  const f = focusedRun.value?.routineId === r.id ? focusedRun.value.run : null;
  const tabs = tabsOf(r);
  const tab = canvasTabOf(tabs);
  const handledFocus = useRef<string | null>(null);
  useEffect(() => {
    if (!f || handledFocus.current === f.id) return;
    handledFocus.current = f.id;
    if (routeQuery.value.get('tab') !== 'runs') canvasAddress({ tab: 'runs' }, { replace: true });
  }, [f?.id]);
  const togglePause = () => void api.updateRoutine(r.id, { paused: !r.paused })
    .then(() => showToast(tr(r.paused ? 'routines.resumed' : 'routines.paused'), async () => { await api.updateRoutine(r.id, { paused: r.paused }); }), failed);
  const more: ActionMenuItem[] = [
    // What it delivered, in Entregables, by its id; not offered with Entregables off.
    // A flow's files are not deliverables: each run lists what it left, so it is not offered there.
    ...(isOn('deliverables') && r.kind !== 'flow' ? [{ label: tr('routines.seeDelivered'), icon: 'deliverables' as const, onClick: () => go('deliverables', undefined, undefined, { routine: r.id }) }] : []),
    // «Pasarla a pasos»: an AI routine, on demand; the session says first whether steps are worth it.
    ...(r.kind === 'ai' ? [{ label: tr('flows.toSteps.action'), icon: 'sparkles' as const, onClick: () => setToSteps(true) }] : []),
    // A flow's changes go through a session: «Editar con IA» says what to change, and it proposes the
    // new version, tried with the examples. «Buscar mejoras»: only when the person asks, never on a schedule.
    ...(r.kind === 'flow' ? [
      { label: tr('automate.canvas.editWithAi'), icon: 'pencil' as const, onClick: () => setEditing(true) },
      { label: tr('flows.ask.improve.action'), icon: 'sparkles' as const, onClick: () => setImproving(true) },
    ] : []),
    { label: tr(r.paused ? 'routines.resume' : 'routines.pause'), icon: r.paused ? 'play' : 'stop', server: true, onClick: togglePause },
    { label: tr('routines.remove'), icon: 'trash', danger: true, sep: true, onClick: () => setRemoving(true) },
  ];
  return (
    <AutomateCanvas
      item={{
        kind: 'routine',
        title: r.name,
        meta: <>
          <TypeLabel>{tr(r.kind === 'ai' ? 'routines.cls.ai' : r.kind === 'flow' ? 'routines.cls.flow' : 'routines.cls.script')}</TypeLabel>
          <span>{projectName(r.projectPath)}</span>
          {r.paused && <TypeLabel tone="amber">{tr('routines.pausedWord')}</TypeLabel>}
        </>,
        readOnly: false,
        tabs,
        runs: r.runs.length,
      }}
      tab={tab}
      onTab={(x) => canvasAddress({ tab: x }, { replace: true })}
      actions={<>
        <Button variant="primary" size="sm" icon="play" disabled={launching} onClick={() => void run()}>{tr('routines.runNow')}</Button>
        {/* Its assistant turned off and OpenCode ready: moved by the person, never by itself. */}
        {r.kind === 'ai' && assistantOff(r) && (r.assistant ?? 'claude-code') !== 'opencode' && appState.value?.opencode?.ready ? (
          <Pill label={tr('routines.useOpencode')} menuCls="model-menu" open={moving} onToggle={setMoving}>
            <ModelMenu value={null} assistant="opencode" onPick={(ref) => moveTo(ref)} {...(appState.value.opencode.freeModels ? { onAssistantChooses: () => moveTo(null) } : {})} />
          </Pill>
        ) : null}
        <ActionMenu label={tr('automate.moreActions')} items={more} />
      </>}
    >
      {removing && (
        <div class="ac-notes ac-notes--above">
          <ConfirmBox text={tr('routines.removeBody')} action={tr('routines.removeShort')} onYes={() => void remove()} onNo={() => setRemoving(false)} />
        </div>
      )}
      {waiting !== null && (
        <div class="ac-notes ac-notes--above">
          <ConfirmBox text={tr('routines.removeCards', { n: waiting })} action={tr('routines.removeShort')} onYes={() => void removeAnyway()} onNo={() => setWaiting(null)} />
        </div>
      )}
      {toSteps && <ToStepsDialog routine={r} onClose={() => setToSteps(false)} />}
      {improving && <FlowAskDialog routine={r} purpose="improve" onClose={() => setImproving(false)} />}
      {editing && <FlowAskDialog routine={r} purpose="edit" onClose={() => setEditing(false)} />}
      {tab === 'what' ? <FlowWhat r={r} /> : tab === 'runs' ? <LocalRuns r={r} /> : <RoutineSettings r={r} />}
    </AutomateCanvas>
  );
}
