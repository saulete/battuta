import { api } from './api.ts';
import { route, loadedPageBuild } from './store.ts';
import { scrubClientReport, type ClientErrorReport } from '../../src/shared/client-error.ts';

/** How many reports a tab sends in a minute at most; the same error is sent once in ten minutes. */
export const CLIENT_REPORTS_PER_MINUTE = 5;
const SAME_AGAIN_MS = 10 * 60_000;

const sentAt: number[] = [];
const lastBySignature = new Map<string, number>();
let sending = false;

/** For the tests: start again with nothing sent. */
export function resetClientReports(): void {
  sentAt.length = 0;
  lastBySignature.clear();
}

/**
 * A page error to the server's log (spec 4): its message, its stack and the screen it broke on, scrubbed
 * here and again in the server; never a chat's text, a path or a key. A few a minute at most, the same
 * one once, and a failure to send it is never reported again (no loop).
 */
export function reportClientError(err: unknown, source: ClientErrorReport['source'], now = Date.now()): void {
  if (sending) return;
  const e = err instanceof Error ? err : null;
  const report = scrubClientReport({
    message: e ? `${e.name}: ${e.message}` : typeof err === 'string' ? err : 'error',
    stack: e?.stack,
    screen: route.value,
    page: loadedPageBuild(),
    source,
    at: now,
  });
  const signature = `${report.screen}|${report.message}`;
  const last = lastBySignature.get(signature);
  if (last !== undefined && now - last < SAME_AGAIN_MS) return;
  while (sentAt.length && now - sentAt[0]! >= 60_000) sentAt.shift();
  if (sentAt.length >= CLIENT_REPORTS_PER_MINUTE) return;
  sentAt.push(now);
  lastBySignature.set(signature, now);
  sending = true;
  void api.clientError(report).catch(() => {}).finally(() => { sending = false; });
}

/** Errors nothing caught, and promises nobody waited for: reported as the boundary's are. */
export function installErrorReporting(win: Window): void {
  win.addEventListener('error', (ev) => reportClientError((ev as ErrorEvent).error ?? (ev as ErrorEvent).message, 'error'));
  win.addEventListener('unhandledrejection', (ev) => reportClientError((ev as PromiseRejectionEvent).reason, 'rejection'));
}
