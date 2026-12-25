import { join } from 'node:path';
import { z } from 'zod';
import { readTextFile, writeJsonAtomic } from './store.ts';
import type { Secrets } from './secrets.ts';

/**
 * The saved keys a restore left without a known destination (core/key-destinations.ts): they stay in
 * the store, whichever it is, and nobody reads them until the person types them again. It is one
 * list next to the person's data, looked at in the one place every key is read, so each piece finds
 * what it already knows how to say: that its key is missing. Never in a copy, never replaced by one.
 */
export const HELD_FILE = 'keys-held.json';
/** Every kind of key with a destination: held whole when what the list says cannot be known. */
const ALL = ['provider', 'mail', 'connector', 'tracing', 'page-source'];

/** Each name held, with every name under it, and the ones typed again since. */
type Held = Record<string, string[]>;
const HeldSchema = z.object({ version: z.literal(1), held: z.record(z.string(), z.array(z.string())) });
const everything = (): Held => Object.fromEntries(ALL.map((n) => [n, []]));
const under = (scope: string, name: string): boolean => name === scope || name.startsWith(`${scope}.`);

async function read(file: string): Promise<Held> {
  const text = await readTextFile(file).catch(() => '');
  if (text === null) return {};
  try { return HeldSchema.parse(JSON.parse(text)).held; } catch {
    console.error(`secrets: ${HELD_FILE} cannot be read; every saved key with an address waits until it is typed again`);
    return everything();
  }
}

/** Holds these names from now on, also the ones typed again after an earlier restore. */
export async function holdKeys(dataHome: string, scopes: readonly string[]): Promise<void> {
  if (!scopes.length) return;
  const file = join(dataHome, HELD_FILE);
  await writeJsonAtomic(file, { version: 1, held: { ...await read(file), ...Object.fromEntries(scopes.map((s) => [s, []])) } });
}

/**
 * The store with the held names read as missing. One typed again is saved and let go. A key given by a
 * variable is not a saved one: whoever administers the machine gives it, and it is never held.
 * `all`: a restore could not write its list, so nothing with a destination is read on this run.
 */
export async function withHeldKeys(inner: Secrets, dataHome: string, all = false): Promise<Secrets> {
  const file = join(dataHome, HELD_FILE);
  const held = await read(file);
  const lists = all ? [held, everything()] : [held];
  const waits = (name: string): boolean => lists.some((l) => Object.entries(l).some(([scope, typed]) => under(scope, name) && !typed.includes(name))) && (inner.variableHint?.(name) ?? null) === null;
  // One write at a time: two keys typed at once are both let go.
  let writing: Promise<unknown> = Promise.resolve();
  const letGo = (name: string): Promise<void> => {
    const run = writing.then(async () => {
      const waiting = lists.flatMap((l) => Object.entries(l)).filter(([scope, typed]) => under(scope, name) && !typed.includes(name)).map(([, typed]) => typed);
      if (!waiting.length) return;
      for (const typed of waiting) typed.push(name);
      // Not written: it would be held again after a restart, so it is said now and stays held.
      try { await writeJsonAtomic(file, { version: 1, held }); } catch (e) {
        for (const typed of waiting) typed.splice(typed.indexOf(name), 1);
        throw e;
      }
    });
    writing = run.catch(() => {});
    return run;
  };
  const out: Secrets = Object.create(inner) as Secrets;
  out.held = waits;
  out.get = async (name) => (waits(name) ? null : inner.get(name));
  out.set = async (name, value) => { await inner.set(name, value); await letGo(name); };
  if (inner.getLong) out.getLong = async (name) => (waits(name) ? null : inner.getLong!(name));
  if (inner.setLong) out.setLong = async (name, value) => { await inner.setLong!(name, value); await letGo(name); };
  return out;
}
