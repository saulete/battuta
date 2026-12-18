import type { ImapClient } from '../imap.ts';

interface Running {
  controller: AbortController;
  client: ImapClient | null;
}

/**
 * One search in an account at a time: a new one cancels the one running, and both «Buscar también
 * en la cuenta» and «Cargar más» wait in the same line. Each keeps its own connection, never the
 * one the account's watch holds in IDLE. Cancelling — the button, or the page closing — closes that
 * connection, so nothing is left waiting for a server.
 */
export class MailSearches {
  private readonly running = new Map<string, Running>();

  async run<T>(account: string, signal: AbortSignal | undefined, fn: (signal: AbortSignal, own: (client: ImapClient | null) => void) => Promise<T>): Promise<T> {
    const previous = this.running.get(account);
    if (previous) {
      previous.controller.abort();
      previous.client?.close();
    }
    const entry: Running = { controller: new AbortController(), client: null };
    this.running.set(account, entry);
    const own = (client: ImapClient | null): void => {
      entry.client = client;
      if (entry.controller.signal.aborted) client?.close();
    };
    const stop = (): void => {
      entry.controller.abort();
      entry.client?.close();
    };
    signal?.addEventListener('abort', stop, { once: true });
    try {
      return await fn(entry.controller.signal, own);
    } finally {
      signal?.removeEventListener('abort', stop);
      if (this.running.get(account) === entry) this.running.delete(account);
    }
  }
}
