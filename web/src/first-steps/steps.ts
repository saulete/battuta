import { signal } from '@preact/signals';
import { useEffect } from 'preact/hooks';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { api } from '../api.ts';
import { launchDraft } from '../launch-draft.ts';
import { mailLive } from '../mail.ts';
import { isOn, officeKey } from '../modules.ts';
import { routinesView } from '../routines.ts';
import { projects, projectsLoaded, sessions, sessionsLoaded } from '../sessions.ts';
import { appState, go } from '../store.ts';
import { loadTasksModel, tasksLive, tasksModel } from '../tasks.ts';
import { saveUiPrefs } from '../ui-prefs.ts';
import type { AskExampleId } from '../components/AskExamples.tsx';

/** What a new person does first, in this order; each one is ticked by a fact and opens its own screen. */
export type FirstStepId = 'ask' | 'project' | 'mail' | 'notifications' | 'routine';
/** What the guide in Ajustes explains besides, with nothing to tick. */
export type ExtraStepId = 'assistant' | 'recipe';

interface StepDef {
  title: Key;
  line: Key;
  /** What it is and how it is done, in Markdown. */
  brief: Key;
  go: Key;
  /** Offered only with this module on. */
  module?: string;
  ideas?: readonly AskExampleId[];
  open: () => void;
}

/** The Asistente's box, with a message written in it when there is one: the person sends it. */
export function askInGuide(text?: string): void {
  if (text) launchDraft.value = { projectId: projects.peek().find((p) => p.space && p.exists && !p.hidden)?.id ?? null, text };
  go('your-turn', undefined, undefined, { guide: '1' });
}

/** Read at each draw: some words follow the developer tools being on. */
export const stepDef = (id: FirstStepId | ExtraStepId): StepDef => {
  switch (id) {
    case 'ask': return { title: 'firstSteps.step.ask.title', line: 'firstSteps.step.ask.line', brief: officeKey('firstSteps.step.ask.brief', 'firstSteps.step.ask.briefOffice'), go: 'firstSteps.step.ask.go', ideas: ['letter', 'summary', 'sheet', 'meeting'], open: () => askInGuide() };
    case 'project': return { title: 'firstSteps.step.project.title', line: 'firstSteps.step.project.line', brief: officeKey('firstSteps.step.project.brief', 'firstSteps.step.project.briefOffice'), go: 'firstSteps.step.project.go', open: () => go('projects', 'add') };
    case 'mail': return { title: 'firstSteps.step.mail.title', line: 'firstSteps.step.mail.line', brief: 'firstSteps.step.mail.brief', go: 'firstSteps.step.mail.go', module: 'mail', open: () => go('settings', 'mail') };
    case 'notifications': return { title: officeKey('firstSteps.step.notifications.title', 'firstSteps.step.notifications.titleOffice'), line: 'firstSteps.step.notifications.line', brief: officeKey('firstSteps.step.notifications.brief', 'firstSteps.step.notifications.briefOffice'), go: 'firstSteps.step.notifications.go', open: () => go('settings', 'notifications') };
    case 'routine': return { title: 'firstSteps.step.routine.title', line: 'firstSteps.step.routine.line', brief: officeKey('firstSteps.step.routine.brief', 'firstSteps.step.routine.briefOffice'), go: 'firstSteps.step.routine.go', module: 'routines', ideas: ['weekly', 'news', 'rivals'], open: () => go('routines', 'new') };
    case 'assistant': return { title: 'firstSteps.step.assistant.title', line: 'firstSteps.step.assistant.line', brief: officeKey('firstSteps.step.assistant.brief', 'firstSteps.step.assistant.briefOffice'), go: 'firstSteps.step.assistant.go', open: () => go('settings', 'providers') };
    case 'recipe': return { title: 'firstSteps.step.recipe.title', line: 'firstSteps.step.recipe.line', brief: officeKey('firstSteps.step.recipe.brief', 'firstSteps.step.recipe.briefOffice'), go: 'firstSteps.step.recipe.go', module: 'recipes', ideas: ['summary', 'review', 'translate'], open: () => go('recipes') };
  }
};

const STEPS: readonly FirstStepId[] = ['ask', 'project', 'mail', 'notifications', 'routine'];
const EXTRAS: readonly ExtraStepId[] = ['assistant', 'recipe'];
const offered = (id: FirstStepId | ExtraStepId): boolean => { const m = stepDef(id).module; return !m || isOn(m); };
export const extraSteps = (): ExtraStepId[] => EXTRAS.filter(offered);

export interface FirstStepsView {
  steps: { id: FirstStepId; done: boolean }[];
  done: number;
  /** The first one still to do; null with all of them done. */
  next: FirstStepId | null;
}

/** The mail accounts connected; null until read. */
const accounts = signal<number | null>(null);
let accountsRead = 0;
async function loadAccounts(): Promise<void> {
  const read = ++accountsRead;
  const n = await api.mail.settings().then((v) => v.accounts.length, () => 0);
  if (read === accountsRead) accounts.value = n;
}

/**
 * An install from before these steps were facts has them as tasks in Mi Espacio, with these ids.
 * They are the person's: read, never changed.
 */
const LEGACY = 'first-step-';
const legacyTasks = () => {
  const m = tasksModel.value;
  return m ? [...m.open, ...m.done, ...(m.discarded ?? [])].filter((x) => x.id.startsWith(LEGACY)) : [];
};
const legacyOpen = (): boolean => legacyTasks().some((x) => x.stage !== 'done' && x.stage !== 'discarded');
/** Ticked or discarded there: it stays done here. */
const legacyDone = (id: FirstStepId): boolean => legacyTasks().some((x) => x.id === LEGACY + id && (x.stage === 'done' || x.stage === 'discarded'));

function factOf(id: FirstStepId): boolean {
  switch (id) {
    case 'ask': {
      const demo = projects.value.find((p) => p.demo)?.path;
      return sessions.value.some((s) => s.origin !== 'routine' && s.projectPath !== demo);
    }
    case 'project': return projects.value.some((p) => p.exists && !p.hidden && !p.space && !p.demo && !p.system && !p.app);
    case 'mail': return (accounts.value ?? 0) > 0;
    case 'notifications': return appState.value?.notifications === 'on';
    case 'routine': return routinesView.value.routines.length > 0;
  }
}

/** The steps as they are now; null until everything they read has come. */
export function firstStepsNow(): FirstStepsView | null {
  if (!sessionsLoaded.value || !projectsLoaded.value) return null;
  if (isOn('mail') && accounts.value === null) return null;
  const steps = STEPS.filter(offered).map((id) => ({ id, done: factOf(id) || legacyDone(id) }));
  return { steps, done: steps.filter((s) => s.done).length, next: steps.find((s) => !s.done)?.id ?? null };
}

/** Whether this person has them in Te toca: until they are done or taken away. */
export const firstStepsOpen = (): boolean => {
  const saved = appState.value?.ui.firstSteps;
  return saved === undefined ? legacyOpen() : saved === 'open';
};

/** What Te toca shows of them: nothing once done or taken away. */
export function shownFirstSteps(): (FirstStepsView & { next: FirstStepId }) | null {
  if (!firstStepsOpen()) return null;
  const now = firstStepsNow();
  return now?.next ? { ...now, next: now.next } : null;
}

export const setFirstSteps = (to: 'open' | 'closed'): void => saveUiPrefs({ firstSteps: to });
/** The whole guide, always there. */
export const openFirstStepsGuide = (): void => go('settings', 'firstSteps');

/** Reads what the steps need (nothing when they are not shown), and puts them away once all are done. */
export function useFirstSteps(always = false): void {
  const saved = appState.value?.ui.firstSteps;
  const needed = always || saved !== 'closed';
  const mailOn = isOn('mail');
  const mailChange = mailLive.value;
  useEffect(() => { if (needed && mailOn) void loadAccounts(); }, [needed, mailOn, mailChange]);
  const legacy = needed && saved === undefined;
  const taskChange = tasksLive.value;
  useEffect(() => { if (legacy && (taskChange > 0 || tasksModel.peek() === null)) void loadTasksModel(); }, [legacy, taskChange]);
  const over = firstStepsOpen() && firstStepsNow()?.next === null;
  useEffect(() => { if (over) setFirstSteps('closed'); }, [over]);
}
