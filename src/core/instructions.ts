import type { InstructionsFileView, InstructionsName } from '../shared/instructions.ts';

export interface InstructionsWrite { name: InstructionsName; text: string; etag: string | null }
/**
 * What writing one or two instruction files did: `written`, in order; `conflict`: a file was not
 * the one the page had, and nothing was written; `failed`: the files before it were written and
 * this one was not (the page says exactly that); `unreadable`: a file to be written over cannot be
 * read (binary or too big), so nothing was written. `etags`: the new tag of each file written, so
 * the page goes on from them without waiting for its next look.
 */
export type InstructionsWriteResult = {
  written: InstructionsName[]; conflict?: InstructionsName; failed?: InstructionsName; unreadable?: InstructionsName;
  etags?: Partial<Record<InstructionsName, string>>;
};

export interface InstructionsWriteDeps {
  /** The two files as they are now (readInstructions). */
  look(): Promise<InstructionsFileView[]>;
  /** «Guardar» of Ficheros: Historial before and after, only over the version with `etag` (null: a new one). */
  save(name: InstructionsName, text: string, etag: string | null): Promise<{ etag: string } | { conflict: true; etag: string }>;
}

/**
 * «Pasar a AGENTS.md» and the Office profile's save of both files: every file's tag is
 * checked before anything is written, so a stale one writes nothing; then each is saved in turn
 * through Ficheros' save. Never through a link nor onto a folder: those are a conflict too.
 */
export async function writeInstructions(writes: InstructionsWrite[], deps: InstructionsWriteDeps): Promise<InstructionsWriteResult> {
  const now = await deps.look();
  for (const w of writes) {
    const f = now.find((x) => x.name === w.name);
    const plain = !f || f.kind === 'none' || f.kind === 'file' || f.kind === 'imports';
    const tag = !f || f.kind === 'none' ? null : f.etag;
    if (!plain || tag !== w.etag || (w.etag !== null && tag === null)) return { written: [], conflict: w.name };
    // Never over a text the person could not see: «Pasar a AGENTS.md» would lose it.
    if (f && f.kind !== 'none' && f.text === null) return { written: [], unreadable: w.name };
  }
  const written: InstructionsName[] = [];
  const etags: Partial<Record<InstructionsName, string>> = {};
  for (const w of writes) {
    let r;
    try { r = await deps.save(w.name, w.text, w.etag); } catch (e) {
      if (!written.length) throw e;
      return { written, failed: w.name, etags };
    }
    if ('conflict' in r) return written.length ? { written, failed: w.name, etags } : { written, conflict: w.name };
    written.push(w.name);
    etags[w.name] = r.etag;
  }
  return { written, etags };
}
