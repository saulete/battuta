import type { EventHub } from '../server/events.ts';
import type { SessionManager } from '../core/sessions.ts';
import type { Routines } from '../core/routines.ts';
import type { Trash } from '../core/trash.ts';
import type { Deliverables } from '../core/deliverables.ts';
import type { LinkedCopies } from '../core/linked-copies.ts';
import type { FileHistory } from '../core/history.ts';
import type { Backups } from '../core/backups.ts';
import type { ExternalSessions } from '../core/external.ts';
import type { Modules } from '../core/modules.ts';
import type { Settings } from '../core/prefs.ts';
import type { Gate } from '../core/gate.ts';
import type { Conversation, ConversationReader, RegistryEntry } from '../core/conversation-reader.ts';
import type { Usage } from '../core/usage.ts';
import { DEFAULT_DAYS } from '../system/history.ts';
import { purgeRestoreAsides } from '../system/restore-apply.ts';
import { sweepOldEntries } from '../system/temp-sweep.ts';
import { opencodeTmpDir } from '../core/opencode-launch.ts';
import type { Paths } from '../system/paths.ts';
import { refreshSettings } from '../core/settings-file.ts';

export interface PassesDeps {
  opts: { passes?: false };
  paths: Paths;
  settings: Settings;
  settingsFile: string;
  modules: Modules;
  hub: EventHub;
  sessions: SessionManager;
  routines: Routines;
  trash: Trash;
  deliverables: Deliverables;
  linked: LinkedCopies;
  fileHistory: FileHistory;
  backups: Backups;
  external: ExternalSessions;
  gate: Gate;
  usage: Usage;
  reader: ConversationReader;
  pollLive: (registry?: RegistryEntry[]) => Promise<void>;
  sweep: () => Promise<void>;
  refreshParked: () => void;
  transcriptOf: (id: string) => Promise<Conversation | null>;
  limitsChanged: () => void;
  /** The versions flows keep of what they replace, past their days (core/flows/kept.ts). */
  flowsSweep?: () => Promise<void>;
  getLimitWas: () => boolean;
  getCloseOffer: () => number | null;
  indexPass: () => void;
  docsPass: () => void;
}

export function createPasses(d: PassesDeps): {
  timers: ReturnType<typeof setInterval>[];
  /** A timer of a later phase: unref'd, and cleared at once with `passes: false`, like the others. */
  add: (...more: ReturnType<typeof setTimeout>[]) => void;
} {
  let limitsChecking = false;
  /** The 2-second look at live Claude processes: one registry read for both the orphans and the outside list. */
  let liveTickBusy = false;
  const liveTick = async () => {
    if (liveTickBusy) return;
    liveTickBusy = true;
    try {
      const reg = await d.reader.registry({ checkStart: d.sessions.ownedIds(), strict: true }).catch(() => null);
      if (reg) { await d.sessions.checkOrphans(reg); await d.pollLive(reg); }
      else { await d.sessions.checkOrphans(); await d.pollLive(); }
    } finally { liveTickBusy = false; }
  };
  /** A pass that runs a while after the start and then once a day. */
  const soonThenDaily = (first: number, run: () => void) => [setTimeout(run, first), setInterval(run, 24 * 60 * 60_000)];
  const timers = [
    setInterval(() => void d.sessions.hibernateIdle(), 60_000),
    setInterval(() => void liveTick(), 2_000),
    setInterval(() => void d.trash.purge().catch((e: unknown) => console.error('trash purge:', e)), 24 * 60 * 60_000),
    setInterval(() => void purgeRestoreAsides(d.paths.battutaHome).catch(() => {}), 24 * 60 * 60_000),
    setInterval(() => void d.sweep(), 24 * 60 * 60_000),
    setInterval(() => void d.refreshParked(), 60_000),
    setInterval(() => void d.backups.tick().catch((e: unknown) => console.error('backup:', e)), 60_000),
    setInterval(() => void d.sessions.wakeArchived(async (id) => (await d.transcriptOf(id))?.mtimeMs ?? null).catch(() => {}), 60_000),
    // An archived outside one comes back the same way: new activity in its transcript.
    setInterval(() => void d.sessions.wakeOutsideArchived(async (id) => (await d.transcriptOf(id))?.mtimeMs ?? null).then((ids) => {
      if (!ids.length) return;
      d.external.invalidate();
      for (const id of ids) d.hub.publish('external-changed', { id });
    }).catch(() => {}), 60_000),
    setInterval(() => void d.routines.tick(), 30_000),
    // When a plan limit ends, what it held goes (spec 6).
    // Idempotent: what a limit held goes as soon as no limit holds, also after a restart.
    // limits.json edited by hand or by another instance applies here; not more often, for the
    // file systems that keep its time to the second. The person's messages a limit held in an older version
    // go, unless Battuta is closed to new work or a close waits for «Retomar».
    setInterval(() => {
      if (limitsChecking) return;
      limitsChecking = true;
      void d.usage.reload().then((changed) => {
        const was = d.getLimitWas();
        if (changed || (was && d.usage.limitedUntil() === null)) d.limitsChanged();
        else if (!d.getLimitWas()) d.sessions.releaseLimitHolds();
        if (!d.gate.closed() && d.getCloseOffer() === null) d.sessions.releasePersonLimitHolds();
      }).catch((e: unknown) => console.error('limits:', e)).finally(() => { limitsChecking = false; });
    }, 30_000),
    setTimeout(() => void d.sweep(), 60_000),
    // The pieces of documents nobody names any more (spec 6): once a day too, not only at start.
    setInterval(() => void d.deliverables.sweep().catch((e: unknown) => console.error('deliverables sweep:', e)), 24 * 60 * 60_000),
    // Dead rows of Entregables: this person's register, in the background, never at start;
    // only records, whether the module is on or not (rows made with it off are the ones without a copy).
    ...soonThenDaily(75_000, () => void d.deliverables.pruneDead().catch((e: unknown) => console.error('deliverables prune:', e))),
    // Automatic versions past Historial's days: through the trash, only with the module on.
    ...soonThenDaily(80_000, () => void (d.modules.on('deliverables') ? d.deliverables.expireAuto({ days: d.settings.historyDays ?? DEFAULT_DAYS }) : null)?.catch((e: unknown) => console.error('deliverables expire:', e))),
    // The copies of the files the answers named, past Historial's days: whether the module is on or not, as Historial.
    ...soonThenDaily(85_000, () => void d.linked.expire({ days: d.settings.historyDays ?? DEFAULT_DAYS }).catch((e: unknown) => console.error('linked copies expire:', e))),
    // Historial's retention runs whether the module is on or not: what was kept still expires.
    ...soonThenDaily(90_000, () => void d.fileHistory.sweep().catch((e: unknown) => console.error('history sweep:', e))),
    ...soonThenDaily(95_000, () => void d.flowsSweep?.().catch((e: unknown) => console.error('flow versions sweep:', e))),
    // OpenCode's temporary folder (TMPDIR, TEMP, TMP), which no system empties: what is days old goes.
    ...soonThenDaily(100_000, () => void sweepOldEntries(opencodeTmpDir(d.paths.battutaHome))),
    // The shared settings.json: what another person's core wrote is used here within seconds, never after a restart.
    setInterval(() => void refreshSettings(d.settingsFile, d.settings).catch((e: unknown) => console.error('settings:', e)), 2_000),
    setTimeout(d.indexPass, 15_000),
    setInterval(d.indexPass, 60_000),
    setTimeout(d.docsPass, 30_000),
    setInterval(d.docsPass, 5 * 60_000),
  ];
  const off = d.opts.passes === false;
  const add = (...more: ReturnType<typeof setTimeout>[]): void => {
    for (const t of more) { t.unref(); if (off) clearInterval(t); timers.push(t); }
  };
  for (const t of timers) { t.unref(); if (off) clearInterval(t); }
  return { timers, add };
}
