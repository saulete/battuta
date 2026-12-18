import { signal } from '@preact/signals';

/** One toast at a time, 8 s, with an optional Deshacer (spec 8). */
export interface ToastAction { label: string; run: () => void | Promise<void> }
export interface Toast {
  id: number;
  text: string;
  undo?: () => void | Promise<void>;
  actions?: ToastAction[];
  /** How long it stays; the move bar asks for its 15 s. */
  ms?: number;
  /** The pointer or the focus entered the toast: the mail move holds its undo window. */
  pause?: () => void | Promise<void>;
  /** It left: the window goes on. */
  resume?: () => void | Promise<void>;
  /** A failure: the text is an alert, not a status. */
  alert?: boolean;
}
export const toast = signal<Toast | null>(null);
let n = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
/** The visual countdown, which the mail move pauses with the pointer; the server has its own. */
let deadline = 0;
let left = 0;
let paused = false;

/** A toast with Deshacer or next steps: it may be the only way back, so it is never just dropped. */
const keeps = (v: Toast | null): boolean => !!v && (!!v.undo || !!v.actions?.length);

/** How long each kind stays on screen: next steps a little longer. */
const timeOf = (v: Toast): number => v.ms ?? (v.actions?.length ? 15_000 : 8000);

/**
 * Toasts with Deshacer or next steps waiting for the screen, the next one first: one
 * the user's own toast covered comes back first, one from the server waits at the end. At most
 * QUEUE_MAX: past that, the oldest goes (it is still in Ajustes › Papelera, or done by hand).
 */
const queue: Toast[] = [];
export const QUEUE_MAX = 3;

function bound(): void {
  while (queue.length > QUEUE_MAX) {
    const oldest = queue.reduce((a, b) => (b.id < a.id ? b : a));
    queue.splice(queue.indexOf(oldest), 1);
  }
}

function put(t: Toast): void {
  clearTimeout(timer);
  toast.value = t;
  arm(t, timeOf(t));
}

/** The toast's own timer; the server has a separate one for the move it shows. */
function arm(t: Toast, ms: number): void {
  clearTimeout(timer);
  left = Math.max(0, ms);
  deadline = Date.now() + left;
  paused = false;
  timer = setTimeout(() => {
    if (toast.value?.id === t.id) toast.value = null;
  }, left);
}

/**
 * What the user just did: it shows at once. A toast with Deshacer or next steps that it covers is
 * not lost: it goes back to the front of the queue and shows again once this one goes.
 */
function own(t: Toast): number {
  const was = toast.peek();
  if (was && keeps(was)) { queue.unshift(was); bound(); }
  put(t);
  return t.id;
}

/** Shows a toast for what the user just did, and says its id so whoever showed it can take it away. */
export function showToast(text: string, undo?: Toast['undo'], o: { ms?: number; pause?: Toast['pause']; resume?: Toast['resume']; alert?: boolean } = {}): number {
  return own({
    id: ++n, text,
    ...(undo ? { undo } : {}),
    ...(o.ms !== undefined ? { ms: o.ms } : {}),
    ...(o.pause ? { pause: o.pause } : {}),
    ...(o.resume ? { resume: o.resume } : {}),
    ...(o.alert ? { alert: true } : {}),
  });
}

/**
 * Changes the toast on screen without queueing the old one: the move bar adds a second move and
 * says «2 movidos a Normal». It starts its time again, because the newest move starts it.
 */
export function updateToast(id: number, patch: Pick<Partial<Toast>, 'text' | 'undo' | 'pause' | 'resume' | 'ms'>): void {
  const t = toast.peek();
  if (!t || t.id !== id) return;
  put({ ...t, ...patch });
}

/** The pointer or the focus entered the toast: its countdown waits, and its pause callback runs. */
export function holdToast(id: number): void {
  if (toast.peek()?.id !== id) return;
  if (paused) return;
  left = Math.max(0, deadline - Date.now());
  paused = true;
  clearTimeout(timer);
  void toast.peek()?.pause?.();
}

/** It left: the countdown goes on with what was left, and its resume callback runs. */
export function resumeToast(id: number): void {
  const t = toast.peek();
  if (!t || t.id !== id || !paused) return;
  paused = false;
  deadline = Date.now() + left;
  timer = setTimeout(() => {
    if (toast.value?.id === t.id) toast.value = null;
  }, left);
  void t.resume?.();
}

/** A toast with its next steps («Juntado con main» · Subir · Cerrar la sesión), a little longer on screen. */
export function showToastActions(text: string, actions: ToastAction[]): number {
  return own({ id: ++n, text, actions });
}

/**
 * A toast with Deshacer the user did not just cause (a worktree the server put in the trash): it
 * never covers a toast with Deshacer or next steps, nor goes before one waiting. It waits at the
 * end of the queue and shows, with its own 8 s, once those go.
 */
export function showToastLater(text: string, undo: NonNullable<Toast['undo']>): number {
  const t: Toast = { id: ++n, text, undo };
  if (keeps(toast.peek()) || queue.length) { queue.push(t); bound(); } else put(t);
  return t.id;
}

/** Takes that toast away if it is still on screen or still waiting: another one shown since stays. */
export function hideToast(id: number | null): void {
  if (id === null) return;
  const i = queue.findIndex((q) => q.id === id);
  if (i >= 0) queue.splice(i, 1);
  if (toast.value?.id === id) {
    const v = toast.peek();
    // Closing the bar is «keep it»: if its window was held, let it go now.
    void v?.resume?.();
    clearTimeout(timer);
    paused = false;
    toast.value = null;
  }
}

/** Whether that toast is the one on screen or one waiting: a cover does not lose its Undo. */
export function toastPending(id: number): boolean {
  return toast.peek()?.id === id || queue.some((q) => q.id === id);
}

/** A passive notice waiting for a toast with Deshacer or next steps to go: the last one. */
let waiting: string | null = null;

/**
 * A notice nobody asked for just now («recargado», from a watch): it never covers a toast with
 * Deshacer or next steps, which may be the only way back (the draft of «Quedarme con la
 * suya»), nor goes before one waiting. It waits and shows once those go.
 */
export function showNotice(text: string): void {
  if (keeps(toast.peek()) || queue.length) { waiting = text; return; }
  put({ id: ++n, text });
}

/** Forgets a notice still waiting: what it was about is no longer on screen (another file, the panel closed). */
export function dropNotice(): void {
  waiting = null;
  coming = null;
}

/** The notice about to show, right after the toast it waited for went; dropNotice can still stop it. */
let coming: string | null = null;
toast.subscribe((v) => {
  if (v !== null) return;
  if (waiting !== null) { coming = waiting; waiting = null; }
  if (coming === null && !queue.length) return;
  // After whatever cleared it: a Deshacer that shows its own toast keeps it, the rest waits again.
  queueMicrotask(release);
});

/** The screen is free: the next toast waiting, and the notice only once none is left. */
function release(): void {
  if (queue.length) {
    if (toast.peek() === null) put(queue.shift()!);
    if (coming !== null) { waiting = coming; coming = null; }
    return;
  }
  if (coming === null) return;
  const text = coming;
  coming = null;
  showNotice(text);
}
