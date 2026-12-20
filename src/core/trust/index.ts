import { commandAsks, workPlaces } from './command.ts';
import { forbiddenOf, underForbidden } from './places.ts';
import { foldCase, realSpelling, withinFolded } from '../../system/fsinfo.ts';

/**
 * «Confiar en lo que hago en mi ordenador» (spec 6): what Battuta would otherwise ask the person, as
 * its one door (`Access.trusted`) reads it, and the rule of what still asks with the setting on. The
 * callers say what they know (where a file is, a command and where it runs, a request's method, a
 * tool's kind, a program Battuta runs by itself); the rule is here, the same for every card and every assistant.
 *
 * A convenience, not a closed box: the rule reads commands, not what a program does inside, so code
 * the session writes or runs inline (a script, `python -c`, `node -e`) can read and send anything this
 * person can; the texts that offer it say so first. Still asked, always: reading outside the places it
 * works in with a program that reads files, or naming Battuta's data or a credential store; writing an
 * assistant's configuration, git's folder or an environment file, or unpacking or patching names it
 * cannot see; deleting outside the places it works in, or emptying the trash; sending a mail or a
 * message, publishing (any push but the current branch to its own remote) or paying; writing a key, or
 * giving a key the person keeps to a program or an address that had none of their yes; and a
 * connector's tool that writes or sends. A limit (a project held without the web, a company's ceiling, a brake)
 * is never a question and never passes here: the callers check those before.
 */
export type TrustAsk =
  /**
   * A session's read or change of files: `paths`, every file it names (null when the session's own
   * checks refused one, as «Aceptar ediciones» does); `roots`, its folders.
   */
  | { kind: 'files'; write: boolean; paths: readonly string[] | null; roots: readonly string[] }
  /** A shell line (a session's command, a page's program): `roots`, the places it works in. `keys`: it is given keys the person keeps. */
  | { kind: 'command'; command: string; cwd: string; roots: readonly string[]; keys?: boolean }
  /** A request to the web: its method, and whether it carries a key the person keeps. */
  | { kind: 'web'; method: string; keys?: boolean }
  /** A connector's tool, by what its server says of it. */
  | { kind: 'connector-tool'; readOnly: boolean }
  /**
   * A flow's steps of code that run without the enclosure, or tried from a session. `goesOut`: it
   * reaches the web, a connector or the private network, or runs where several people share the
   * server: trust covers only what stays inside the person's computer.
   */
  | { kind: 'flow-code'; goesOut: boolean }
  /**
   * A program of a project that Battuta runs by itself, with no card in front of the person (a
   * routine's script whose code changed since their yes): its command where it runs, working in its
   * project (`roots`). It asks as that line would in a session, and also when it would run anywhere
   * but a place it works in: never in a folder of the system or a whole home.
   */
  | { kind: 'program'; command: string; cwd: string; roots: readonly string[] };

const READS = new Set(['GET', 'HEAD']);

/** Every file strictly below one of the places (a folder itself is a place only for a read), by real paths; never a forbidden place. */
function filesInside(a: Extract<TrustAsk, { kind: 'files' }>, homes: readonly string[], forbidden: readonly string[]): boolean {
  if (!a.paths) return false;
  const places = workPlaces(a.roots, homes);
  if (!places.length) return false;
  const f = forbiddenOf(forbidden, homes);
  return a.paths.every((p) => {
    const real = realSpelling(p);
    return !underForbidden(real, f) && places.some((r) => withinFolded(real, r) && (!a.write || foldCase(real) !== foldCase(r)));
  });
}

/**
 * `homes`: the homes this Battuta knows, so a session opened in one works nowhere without asking;
 * `forbidden`: the places no panel or tool opens (system/files.ts), never reached by trust.
 */
export function stillAsks(a: TrustAsk, homes: readonly string[] = [], forbidden: readonly string[] = []): boolean {
  switch (a.kind) {
    case 'files': return !filesInside(a, homes, forbidden);
    case 'command': return !!a.keys || commandAsks(a.command, a.cwd, a.roots, homes, forbidden);
    case 'web': return !!a.keys || !READS.has(a.method.toUpperCase());
    case 'connector-tool': return !a.readOnly;
    case 'flow-code': return a.goesOut;
    case 'program': return !workPlaces(a.roots, homes).some((p) => withinFolded(realSpelling(a.cwd), p)) || commandAsks(a.command, a.cwd, a.roots, homes, forbidden);
    default: return true;
  }
}

export { commandAsks, workPlaces };
