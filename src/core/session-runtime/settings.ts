/**
 * A session's model, effort and permission mode (spec 6), its model reserve, and «Saltarse los
 * permisos» turned off in Ajustes: every session in it goes to Manual, and a process that does not
 * take Manual is let go. Writes `model`, `modelChain`, `effort`, `ultracode` and `permissionMode`,
 * which sessions.json keeps.
 */
import type { SessionHandle } from '../../engine/engine.ts';
import type { Effort, PermissionMode } from '../../shared/events.ts';
import { CLAUDE, parseRef, refOf } from '../../shared/models.ts';
import { inFlight, modelOf, withTimeout, type SessionIo } from './core.ts';
import { SessionError } from './deps.ts';
import { limitsModelFor } from './project-limits.ts';
import type { Live } from './live.ts';
import { keepsItsHold, unholdLimit, type QueueIo } from './queue.ts';
import { inFlightOf, markCut } from './restart.ts';

/** How many times in a row a process may answer «Saltarse los permisos» to Manual before it is let go. */
const MAX_BYPASS_REFUSALS = 3;

/** What the model, the effort, the mode and leaving «Saltarse los permisos» use of the session manager. */
export type SettingsIo = QueueIo & Pick<SessionIo, 'd' | 'live' | 'get' | 'afterEnding' | 'assistants' | 'save' | 'apply' | 'touch' | 'publishSummary' | 'ensureHandle' | 'flushAfter' | 'detach'>;

/**
 * Takes the next usable entry of a session's model reserve (spec 6, phase 2) and makes it its
 * model. Null when the chain is empty or the change is refused; the chain is kept then.
 */
export async function nextReserve(io: SettingsIo, id: string): Promise<string | null> {
  const l = await io.afterEnding(id);
  const next = l.record.modelChain?.[0];
  if (!next) return null;
  const rest = l.record.modelChain!.slice(1);
  await setModel(io, id, next);
  if (rest.length) l.record.modelChain = rest; else delete l.record.modelChain;
  await io.touch(l);
  return next;
}

/**
 * Same provider: from the next turn (`setModel`). Another provider: a process talks to one address,
 * so it is let go (now if idle, when the turn ends otherwise) and the next message starts it again
 * on the new one, resuming the conversation (spec 6).
 */
export async function setModel(io: SettingsIo, id: string, model: string): Promise<void> {
  const l = await io.afterEnding(id);
  const before = parseRef(l.record.model ?? '');
  const next = parseRef(model);
  // A session whose own launch gives its process its environment (providerEnv off) takes only a model
  // of its own provider (OpenCode's free models) or of a provider that serves it: never one of Claude's,
  // never one of a provider of Claude Code's alone. One whose process takes the card's environment from
  // Battuta (Claude Code) has the card checked when that is built, at its launch.
  if (!io.assistants.traits(l).providerEnv && next.provider !== io.assistants.ownProvider(l.record.assistant) && !(io.d.assistantServes?.(l.record.assistant, next.provider) ?? false)) throw new SessionError('not-for-assistant');
  // A session of a project with limits: only a model they allow, its assistant's.
  limitsModelFor(io, l.record.assistant, (await io.d.projectLimits?.(l.record.projectPath)) ?? null, model);
  // The reference kept and passed on is the one that answers, not a dead variant.
  const kept = modelOf(io, next.provider, next.model);
  l.record.model = kept === next.model ? model : model.includes('/') ? refOf(next.provider, kept) : kept;
  // Until the process says what it applied for the new model.
  delete l.appliedEffort;
  if (next.provider !== before.provider) {
    // Effort levels differ between providers: an assistant that sends only a model's exact level
    // (effortExact) starts the new model with its own; one whose engine maps the chosen level onto
    // each model's keeps it.
    if (io.assistants.able(l.record.assistant, 'effortExact')) delete l.record.effort;
    if (next.provider !== CLAUDE) delete l.record.ultracode;
    // A message in flight or a process still launching counts as a turn: the
    // process goes once it ends, and the next message starts it on the new provider.
    // A background task too: it would die with the process; the switch waits for the last one.
    if (l.relaunch === 'provider' && l.handle && next.provider === l.procProvider) {
      // Back to the provider this process runs, before it was let go: nothing to relaunch; the
      // model changes in it, as within one provider.
      l.relaunch = false;
      // An effort changed while the relaunch waited reached no process: given now, before the model. A
      // refusal never stops the change of model (record.model is already the new one); the engine's
      // setModel applies the effort again for the new model.
      if (!io.assistants.able(l.record.assistant, 'effortExact')) await l.handle.setEffort(l.record.effort ?? null, false).catch((e: unknown) => console.error(`session ${l.record.id}: the effort was not given before going back to its provider:`, e instanceof Error ? e.message : e));
      await l.handle.setModel(kept);
    } else if (l.handle || l.launching) {
      if (inFlight(l) || l.tasks.size > 0) l.relaunch = 'provider';
      else { l.state = 'dormant'; await io.detach(l); }
    }
  } else if (l.handle) {
    await l.handle.setModel(kept);
  }
  l.model = kept;
  // Claude's plan no longer holds it: what waited is not its own limit any more and goes with the
  // provider now chosen (spec 6).
  if (next.provider !== CLAUDE && l.queue.some((q) => q.heldBy === 'limit')) unholdLimit(l, io);
  await io.touch(l);
}

/** Effort and ultracode, in the running process at once (spec 6). */
export async function setEffort(io: SettingsIo, id: string, effort: Effort | null, ultracode: boolean): Promise<void> {
  const l = io.get(id);
  // Ultracode: only an assistant that can (the ultracode capability), on Claude's models.
  if (ultracode && (!io.assistants.able(l.record.assistant, 'ultracode') || parseRef(l.record.model ?? '').provider !== CLAUDE)) throw new SessionError('bad-model');
  if (l.handle && !l.relaunch) { delete l.appliedEffort; await l.handle.setEffort(effort, ultracode); }
  if (effort) l.record.effort = effort; else delete l.record.effort;
  if (ultracode) l.record.ultracode = true; else delete l.record.ultracode;
  await io.touch(l);
}

export async function setMode(io: SettingsIo, id: string, mode: PermissionMode): Promise<void> {
  const l = io.get(id);
  const seq = l.modeSeq = (l.modeSeq ?? 0) + 1;
  if (l.handle) await l.handle.setPermissionMode(mode);
  // A later change came while the process took this one (another Mayús+Tab, or «Saltarse los
  // permisos» turned off): it was sent after this one, and its mode stands.
  if (l.modeSeq !== seq) return;
  l.record.permissionMode = mode;
  await io.touch(l);
  // Turned off in Ajustes while the process was taking it: not even for a moment.
  if (bypassOff(io, mode)) await leaveBypass(io, l, io.d.t('engine.bypassOffNow'));
}

/**
 * «Permitir saltarse los permisos» turned off in Ajustes (spec 6): every session in
 * «Saltarse los permisos» goes to Manual now, a live process too (as Mayús+Tab does), and its chat
 * says so. Its date stays, so it does not move in the lists. One still starting gets the mode when
 * it is up (launch). One whose process runs outside Battuta is Manual here; that process keeps its
 * mode until it ends, and the chat says so.
 */
export async function dropBypass(io: SettingsIo): Promise<void> {
  const inBypass = [...io.live.values()].filter((l) => l.record.permissionMode === 'bypassPermissions');
  await Promise.all(inBypass.map((l) => leaveBypass(io, l, io.d.t(l.orphanPid || l.alsoOutside ? 'engine.bypassOffOutside' : 'engine.bypassOffNow'))));
}

/** «Saltarse los permisos» with its setting off in Ajustes (spec 6): never wanted, never kept. */
export function bypassOff(io: SettingsIo, mode: string): boolean {
  return mode === 'bypassPermissions' && !io.d.allowBypass?.();
}

/**
 * Out of «Saltarse los permisos» now: the record goes to Manual and its chat says so;
 * Battuta's live process is set to Manual too, within `modeTimeoutMs`, one change at a time. If it
 * says it still skips them, it is asked again, at most `MAX_BYPASS_REFUSALS` times in a row. One
 * that does not take it is let go (`letGoInBypass`), so nothing goes on skipping them.
 */
export function leaveBypass(io: SettingsIo, l: Live, text: string): Promise<void> {
  l.modeSeq = (l.modeSeq ?? 0) + 1;
  l.record.permissionMode = 'default';
  // Said once: the process may report the old mode again while it takes the new one.
  const last = l.items.at(-1);
  if (!(last?.kind === 'notice' && last.text === text)) io.apply(l, { type: 'notice', text });
  io.publishSummary(l);
  void io.save();
  // One under way already: a report of the old mode meanwhile was counted, and that one asks again.
  if (l.leavingBypass) return l.leavingBypass;
  const h = l.handle;
  if (!h?.alive) return Promise.resolve();
  const ask = async (): Promise<void> => {
    for (;;) {
      if ((l.bypassRefusals ?? 0) > MAX_BYPASS_REFUSALS) throw new Error('refused');
      l.bypassReported = false;
      await withTimeout(h.setPermissionMode('default'), io.d.modeTimeoutMs ?? 10_000);
      if (l.handle !== h || !l.bypassReported) return;
    }
  };
  const p: Promise<void> = ask().catch(() => letGoInBypass(io, l, h)).finally(() => { if (l.leavingBypass === p) l.leavingBypass = null; });
  l.leavingBypass = p;
  return p;
}

/**
 * A process that does not leave «Saltarse los permisos» goes. What it was doing is
 * «Parada», said as turning the setting off, not as a restart; what waited «Al acabar» for
 * that turn is held, as after Detener, so it never goes before «Seguir». With no turn
 * cut, what waits goes now with a new process, in Manual, as `relaunchIfQuiet` does.
 */
async function letGoInBypass(io: SettingsIo, l: Live, h: SessionHandle): Promise<void> {
  if (l.handle !== h) return;
  const f = inFlightOf(l);
  if (f) { markCut(l, f); l.record.cutBy = 'bypass-off'; }
  if (f?.turn) for (const q of l.queue) if (!keepsItsHold(q)) { q.held = true; q.heldBy = 'stop'; }
  l.state = 'dormant';
  await io.detach(l);
  io.publishSummary(l);
  void io.save();
  if (!f?.turn && l.record.status === 'open' && l.queue.some((q) => !q.held)) void io.ensureHandle(l, true).then(() => io.flushAfter(l)).catch(() => {});
}
