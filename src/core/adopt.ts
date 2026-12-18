/**
 * «Seguir en Battuta» (spec 5): when a session that is not Battuta's counts as stopped, and the
 * waiting for its process to go before Battuta resumes it. Confirmed by a live test (4 Nov 2026).
 */
export interface RegistryReading { alive: boolean; status: string }

export type Stopped = 'gone' | 'stopped' | 'busy';

/** The gap between the two readings of the registry, and how long the transcript must not change. */
const READ_GAP_MS = 3000;
const QUIET_MS = 5000;

interface Readings {
  read: () => Promise<RegistryReading | undefined>;
  transcriptMtime: () => Promise<number>;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}
const sleepOf = (opts: Readings) => opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));

/**
 * gone: no process runs it (adopt now). stopped: its process is idle — registry `idle` in two
 * readings 3 s apart and the transcript quiet for 5 s — so it can be closed outside. busy: not now.
 */
export async function stoppedState(opts: Readings): Promise<Stopped> {
  const now = opts.now ?? Date.now;
  const first = await opts.read();
  if (!first?.alive) return 'gone';
  if (first.status !== 'idle') return 'busy';
  await sleepOf(opts)(READ_GAP_MS);
  const second = await opts.read();
  if (!second?.alive) return 'gone';
  if (second.status !== 'idle') return 'busy';
  return now() - (await opts.transcriptMtime()) >= QUIET_MS ? 'stopped' : 'busy';
}

export type Deletable = 'ok' | 'live' | 'writing';

/**
 * «Borrar…» on an outside session: the same readings as «Seguir en Battuta», but stricter
 * — no process at all in either of the two (an idle one is still live), and the transcript quiet.
 * live: a process has it. writing: something wrote to it a moment ago. A reading that fails throws.
 */
export async function deletableState(opts: Readings): Promise<Deletable> {
  const now = opts.now ?? Date.now;
  if ((await opts.read())?.alive) return 'live';
  await sleepOf(opts)(READ_GAP_MS);
  if ((await opts.read())?.alive) return 'live';
  return now() - (await opts.transcriptMtime()) >= QUIET_MS ? 'ok' : 'writing';
}
