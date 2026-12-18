import type { Key, T } from '../../src/shared/i18n/t.ts';
import { isIdeEntrypoint } from '../../src/shared/session-name.ts';
import { officeKey } from './modules.ts';

/** Where an outside session was born, from its `entrypoint` (spec 5); «battuta»: let go by Battuta. */
export type OutsideOrigin = 'ide' | 'terminal' | 'script' | 'battuta';

export const originOf = (entrypoint: string | null, handedOut = false): OutsideOrigin => {
  const e = entrypoint ?? '';
  if (isIdeEntrypoint(e)) return 'ide';
  // Let go by Battuta: still «De Battuta» while a terminal has it open (the registry says cli then).
  if (handedOut) return 'battuta';
  return e.startsWith('sdk-') ? 'script' : 'terminal';
};

const ORIGIN_KEY: Record<OutsideOrigin, Key> = { ide: 'outside.fromIde', terminal: 'outside.fromCli', script: 'outside.fromScript', battuta: 'outside.fromBattuta' };
export const originKey = (entrypoint: string | null, handedOut = false): Key => {
  const origin = originOf(entrypoint, handedOut);
  return origin === 'ide' ? officeKey('outside.fromIde', 'outside.fromIdeOffice') : ORIGIN_KEY[origin];
};

export interface OutsideLook {
  origin: OutsideOrigin;
  /** No live process in the registry: nothing has it open, wherever it was born. */
  stopped: boolean;
  chip: string;
  /** The header's first words («abierta en el IDE»), or null when stopped (the chip says it). */
  where: string | null;
  banner: string;
  readOnly: string;
  placeholder: string;
}

/**
 * What the view of an outside session says: where it was born (`entrypoint`) is kept
 * apart from what it is doing now, which only the registry knows. «Abierta en el IDE» needs a live
 * process; without one it is «Del IDE · sin proceso» («parada» is already the idle state that lets
 * «Seguir en Battuta» go, spec 5).
 */
export function outsideLook(tr: T, entrypoint: string | null, liveStatus: string | null, folder: string, handedOut = false): OutsideLook {
  const origin = originOf(entrypoint, handedOut);
  const ide = origin === 'ide';
  if (!liveStatus) {
    return {
      origin, stopped: true,
      chip: tr('outside.chipStopped', { origin: tr(originKey(entrypoint, handedOut)) }),
      where: null,
      banner: tr(ide ? officeKey('outside.bannerStoppedIde', 'outside.bannerStoppedIdeOffice') : 'outside.bannerStoppedOther', { folder }),
      readOnly: tr('outside.readOnlyStopped'),
      placeholder: tr('outside.phStopped'),
    };
  }
  const waiting = liveStatus === 'waiting';
  return {
    origin, stopped: false,
    chip: waiting ? tr(ide ? officeKey('outside.chipWaitingIde', 'outside.chipWaitingIdeOffice') : 'outside.chipWaitingTerminal') : liveStatus === 'busy' ? tr('outside.status.busy') : tr(ide ? officeKey('outside.chipIde', 'outside.chipIdeOffice') : 'outside.chipTerminal'),
    where: tr(ide ? officeKey('outside.openInIde', 'outside.openInIdeOffice') : origin === 'script' ? 'outside.openInScript' : 'outside.openInTerminal'),
    banner: tr(waiting ? (ide ? officeKey('outside.bannerWaitingIde', 'outside.bannerWaitingIdeOffice') : 'outside.bannerWaitingTerminal') : (ide ? officeKey('outside.bannerIde', 'outside.bannerIdeOffice') : 'outside.bannerTerminal')),
    readOnly: tr(ide ? officeKey('outside.readOnlyIde', 'outside.readOnlyIdeOffice') : 'outside.readOnlyTerminal'),
    placeholder: tr(ide ? officeKey('outside.phIde', 'outside.phIdeOffice') : 'outside.phTerminal'),
  };
}
