import { posix } from 'node:path';
import type { Readable } from 'node:stream';
import { FilesError, type Files, type FileIdentity } from '../files.ts';
import { WorkerFailure, WorkerHost } from '../worker-host.ts';
import { EXPORT_LIMITS, ExportError, exportFormats, type ConvertTask, type Converted, type ExportFormat } from './convert.ts';
import type { WorkerAnswer, WorkerTask } from './export-worker.ts';
import type { XSheet } from './xlsx-write.ts';

/**
 * «Descargar como…» on the server's side (spec 6). The file and the pictures it names are read
 * here with Ficheros' own checks (a `Files` of the panel's folder: symlinks resolved, never .git
 * nor a forbidden place, nothing outside the folder), then converted in a worker that is stopped
 * past its time. Nothing is written to disk: the file converted goes to the browser as it is.
 * At most `maxWaiting` conversions wait at once; past that, `busy`.
 */
export interface ExporterOptions {
  /** How long one conversion may take in its worker (EXPORT_LIMITS.timeMs). */
  timeMs?: number;
  /** On top of it, for the whole task: starting the worker (5 s; a test on a busy machine gives more). */
  startMs?: number;
  memoryMb?: number;
  maxWaiting?: number;
}

const workerUrl = new URL('./export-worker.ts', import.meta.url);

async function bytesOf(stream: Readable): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  const b = Buffer.concat(chunks);
  return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
}

const isMarkdown = (rel: string) => /\.(md|markdown)$/i.test(rel);

export class Exporter {
  private readonly host: WorkerHost<WorkerTask, WorkerAnswer>;
  private readonly maxWaiting: number;
  private waiting = 0;
  /** How long one conversion may take; read at each one (a test changes it between two). */
  timeMs: number;

  constructor(o: ExporterOptions = {}) {
    this.timeMs = o.timeMs ?? EXPORT_LIMITS.timeMs;
    const startMs = o.startMs ?? 5000;
    this.maxWaiting = o.maxWaiting ?? 4;
    const timeMs = () => this.timeMs;
    this.host = new WorkerHost<WorkerTask, WorkerAnswer>({
      url: workerUrl,
      // Read at each use by the host: a change of `timeMs` counts from the next conversion.
      get itemTimeoutMs() { return timeMs(); },
      get taskTimeoutMs() { return timeMs() + startMs; },
      resourceLimits: { maxOldGenerationSizeMb: o.memoryMb ?? EXPORT_LIMITS.memoryMb },
      // A conversion that failed is the file's fault, not a reason to make the next one wait long.
      backoff: { baseMs: 100, maxMs: 2000 },
    });
  }

  /** Conversions waiting or under way now (at most `maxWaiting`). */
  get busy(): number { return this.waiting; }

  private async run(task: WorkerTask): Promise<WorkerAnswer> {
    if (this.waiting >= this.maxWaiting) throw new ExportError('busy');
    this.waiting++;
    try {
      return await this.host.run(task);
    } catch (e) {
      if (e instanceof WorkerFailure) throw new ExportError(e.kind === 'timeout' || e.kind === 'task-timeout' ? 'timeout' : 'failed');
      throw e;
    } finally {
      this.waiting--;
    }
  }

  private async read(files: Files, rel: string, max: number, expect?: FileIdentity): Promise<Uint8Array> {
    try {
      return await bytesOf((await files.raw(rel, max, expect)).stream);
    } catch (e) {
      if (e instanceof FilesError && e.message === 'too-big') throw new ExportError('too-big');
      throw e;
    }
  }

  /** `rel`, a file of the folder `files` opens, converted to `to`. */
  async export(files: Files, rel: string, to: ExportFormat): Promise<Converted> {
    if (!exportFormats(rel).includes(to)) throw new ExportError('unsupported');
    const md = isMarkdown(rel);
    const bytes = await this.read(files, rel, md ? EXPORT_LIMITS.markdownBytes : EXPORT_LIMITS.csvBytes);
    const images: Record<string, Uint8Array> = {};
    if (md) {
      const refs = await this.run({ kind: 'refs', bytes });
      if (!refs.ok) throw new ExportError(refs.error);
      if (!('refs' in refs)) throw new ExportError('failed');
      let total = 0;
      for (const ref of refs.refs.slice(0, EXPORT_LIMITS.images)) {
        // Relative to the document, and inside the folder: Files refuses anything else.
        const path = posix.normalize(posix.join(posix.dirname(rel.replace(/\\/g, '/')), ref.replace(/\\/g, '/')));
        if (path.startsWith('../') || path === '..') continue;
        const got = await this.read(files, path, EXPORT_LIMITS.imageBytes).catch(() => null);
        if (!got || total + got.length > EXPORT_LIMITS.imagesBytes) continue;
        total += got.length;
        images[ref] = got;
      }
    }
    const task: ConvertTask = { name: rel, bytes, to, images };
    const r = await this.run({ kind: 'convert', task });
    if (!r.ok) throw new ExportError(r.error);
    if (!('out' in r)) throw new ExportError('failed');
    return r.out;
  }

  /** Bytes already made (a report Battuta wrote), converted to `to` without pictures: `name` says their format. */
  async exportBytes(name: string, bytes: Uint8Array, to: ExportFormat): Promise<Converted> {
    if (!exportFormats(name).includes(to)) throw new ExportError('unsupported');
    if (bytes.length > (isMarkdown(name) ? EXPORT_LIMITS.markdownBytes : EXPORT_LIMITS.csvBytes)) throw new ExportError('too-big');
    const r = await this.run({ kind: 'convert', task: { name, bytes, to, images: {} } });
    if (!r.ok) throw new ExportError(r.error);
    if (!('out' in r)) throw new ExportError('failed');
    return r.out;
  }

  /** A workbook of sheets already checked (`toolSheets`), written in the worker. */
  async exportSheets(sheets: XSheet[], title: string): Promise<Converted> {
    const r = await this.run({ kind: 'sheets', sheets, title });
    if (!r.ok) throw new ExportError(r.error);
    if (!('out' in r)) throw new ExportError('failed');
    return r.out;
  }

  /**
   * read_document: the text of an office document `files` opens (`officeFormat`), read in the
   * worker with the same time, memory and waiting limits as a conversion. `expect`: the file must
   * be this very one (`Files.raw`).
   */
  /** An office document's or a PDF's text; a PDF's pages (`maxPages`: only the first ones are read). */
  async text(files: Files, rel: string, max: number, expect?: FileIdentity, maxPages?: number): Promise<{ text: string; cutSheets: string[]; pdf?: { pages: number; read: number; empty: number[]; undecoded: number[] } }> {
    return this.textOf(rel, await this.read(files, rel, max, expect), maxPages);
  }

  /** The same, for bytes already read (a flow's case, read once to take its key): `name` says its format. */
  async textOf(name: string, bytes: Uint8Array, maxPages?: number): Promise<{ text: string; cutSheets: string[]; pdf?: { pages: number; read: number; empty: number[]; undecoded: number[] } }> {
    const r = await this.run({ kind: 'text', name, bytes, ...(maxPages !== undefined ? { maxPages } : {}) });
    if (!r.ok) throw new ExportError(r.error);
    if (!('text' in r)) throw new ExportError('failed');
    return { text: r.text, cutSheets: r.cutSheets, ...(r.pdf ? { pdf: r.pdf } : {}) };
  }

  async stop(): Promise<void> { await this.host.stop(); }
}
