/**
 * «Main ocupada» (spec 6): who keeps a new session out of the project's main checkout.
 * A session, of Battuta or from outside, working there now (a turn running or waiting for a
 * permission), or unsaved work in main while another session is open there. A sleeping or idle
 * session that left nothing half done does not count.
 */
export interface MainOccupants {
  path: string;
  battuta: { cwd: string; name: string; status: string; state: string }[];
  outside: { cwd: string; name: string | null; status: string }[];
  /** Whether main has uncommitted changes. */
  mainDirty: boolean;
}

const WORKING = new Set(['starting', 'running', 'requires_action']);
const OUTSIDE_WORKING = new Set(['busy', 'waiting', 'shell']);

/** The name of who works in the folder now ('' for an outside session without a name), or null. */
export function workingIn(o: Omit<MainOccupants, 'mainDirty'>): string | null {
  const working = o.battuta.find((s) => s.cwd === o.path && s.status === 'open' && WORKING.has(s.state));
  if (working) return working.name;
  const outsideWorking = o.outside.find((s) => s.cwd === o.path && OUTSIDE_WORKING.has(s.status));
  return outsideWorking ? outsideWorking.name ?? '' : null;
}

/** The name of who occupies main ('' for an outside session without a name), or null if it is free. */
export function mainBusyBy(o: MainOccupants): string | null {
  const mine = o.battuta.filter((s) => s.cwd === o.path && s.status === 'open');
  const theirs = o.outside.filter((s) => s.cwd === o.path);
  const working = workingIn(o);
  if (working !== null) return working;
  if (o.mainDirty) {
    if (mine[0]) return mine[0].name;
    if (theirs[0]) return theirs[0].name ?? '';
  }
  return null;
}
