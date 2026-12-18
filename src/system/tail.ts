import { open } from 'node:fs/promises';

/**
 * The last `maxBytes` of a file as whole lines: a transcript or a run log (transcripts reach 200 MB:
 * never read them whole). `truncated` says there is more before.
 */
export async function readTail(path: string, maxBytes: number): Promise<{ lines: string[]; truncated: boolean }> {
  const fh = await open(path, 'r');
  try {
    const { size } = await fh.stat();
    const start = Math.max(0, size - maxBytes);
    const buf = Buffer.alloc(size - start);
    await fh.read(buf, 0, buf.length, start);
    let text = buf.toString('utf8');
    if (start > 0) text = text.slice(text.indexOf('\n') + 1);
    return { lines: text.split('\n').filter((l) => l.trim()), truncated: start > 0 };
  } finally {
    await fh.close();
  }
}
