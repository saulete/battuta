import type { Readable, Writable } from 'node:stream';

/**
 * Reads a secret (a password) without echoing it. On a terminal it turns raw mode on only while it
 * waits and restores it on every exit; a pipe is read whole, so `--stdin` works in a script or from
 * `read -s`. Ctrl+C cancels. What is typed never goes to the output, the process list or a log.
 */
export async function readSecret(prompt: string, input: Readable = process.stdin, output: Writable = process.stdout): Promise<string> {
  if (!(input as Readable & { isTTY?: boolean }).isTTY) {
    let text = '';
    input.setEncoding('utf8');
    for await (const chunk of input) text += chunk as string;
    return text.replace(/\r?\n$/, '');
  }
  const tty = input as Readable & { setRawMode: (mode: boolean) => void };
  if (prompt) output.write(prompt);
  tty.setRawMode(true);
  tty.resume();
  tty.setEncoding('utf8');
  return new Promise<string>((resolve, reject) => {
    let value = '';
    // An escape sequence (an arrow key) is dropped whole instead of becoming characters.
    let escape = false;
    const finish = (error?: Error): void => {
      input.off('data', onData);
      input.off('end', onEnd);
      input.off('error', onError);
      tty.setRawMode(false);
      input.pause();
      output.write('\n');
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (chunk: string | Buffer): void => {
      for (const char of String(chunk)) {
        if (escape) {
          if (/[A-Za-z~]$/.test(char)) escape = false;
          continue;
        }
        if (char === '\u001b') { escape = true; continue; }
        if (char === '\r' || char === '\n') { finish(); return; }
        if (char === '\u0003') { finish(new Error('cancelled')); return; }
        if (char === '\u007f' || char === '\b') { value = value.slice(0, -1); continue; }
        if (char < ' ') continue;
        value += char;
      }
    };
    const onEnd = (): void => finish(new Error('cancelled'));
    const onError = (error: Error): void => finish(error);
    input.on('data', onData);
    input.on('end', onEnd);
    input.on('error', onError);
  });
}
