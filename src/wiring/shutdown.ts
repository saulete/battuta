export interface ShutdownDeps {
  shortQuestions: { close(): Promise<void> };
  stopRunningScripts: () => Promise<void>;
  trialTimers: Map<string, ReturnType<typeof setTimeout>>;
  localSignIn: { close(): void } | null;
  restartPrep: { stop(): void };
  gate: { stop(): void };
  audit: { stop(): void };
  timers: ReturnType<typeof setInterval>[];
  selfUpdate: { stop(): void };
  releaseCheck: { stop(): void };
  releaseUpdate: { stop(): void };
  sdkStore: { stop(): void } | null;
  terminals: { killAll(): void };
  sockets: Set<{ close(code: number, reason: string): void }>;
  indexer: { close(): Promise<void> };
  docs: { stop(): Promise<void> };
  exporter: { stop(): Promise<void> };
  scriptTrialRuns: Set<Promise<void>>;
  mail: { stop(): Promise<void> };
  routines: { flush(): Promise<void> };
  drafts: { flush(): Promise<void> };
  worktrees: { flush(): Promise<void> };
  owners: { flush(): Promise<void> };
  sessions: { shutdown(graceMs?: number, save?: boolean): Promise<void>; flush(): Promise<void> };
  tasks: { flush(): Promise<void> };
  chatLog: { flush(): Promise<void> };
  proposalFile: { flush(): Promise<void>; close(): void };
  generated: { idle(): Promise<void> };
  historyStore: { idle(): Promise<void> };
  dataStore: { close(): Promise<void> } | null;
  extension: { shutdown?(): Promise<void> } | null;
  gateway: { close(): Promise<void> };
  connectors: { close(): Promise<void> } | null;
  server: { closeAllConnections(): void; close(cb: () => void): unknown };
}

/** What the lost-lock stop needs: no store is flushed and nothing is written. */
export interface AbortDeps {
  shortQuestions: ShutdownDeps['shortQuestions'];
  stopRunningScripts: ShutdownDeps['stopRunningScripts'];
  restartPrep: ShutdownDeps['restartPrep'];
  gate: ShutdownDeps['gate'];
  audit: ShutdownDeps['audit'];
  timers: ShutdownDeps['timers'];
  selfUpdate: ShutdownDeps['selfUpdate'];
  releaseCheck: ShutdownDeps['releaseCheck'];
  releaseUpdate: ShutdownDeps['releaseUpdate'];
  sdkStore: ShutdownDeps['sdkStore'];
  terminals: ShutdownDeps['terminals'];
  sockets: ShutdownDeps['sockets'];
  sessions: Pick<ShutdownDeps['sessions'], 'shutdown'>;
  gateway: ShutdownDeps['gateway'];
  connectors: ShutdownDeps['connectors'];
  server: ShutdownDeps['server'];
}

/**
 * The lost-lock stop: no request is served and every child process goes, but no store is flushed
 * and no data file is written. Another process owns the folder now; its files must not be overwritten
 * with what this one had in memory. It is deliberately not `shutdown`.
 */
export async function abortWithoutSaving(d: AbortDeps): Promise<void> {
  d.restartPrep.stop();
  d.gate.stop();
  d.audit.stop();
  for (const t of d.timers) clearInterval(t);
  d.selfUpdate.stop();
  d.releaseCheck.stop();
  d.releaseUpdate.stop();
  d.sdkStore?.stop();
  d.terminals.killAll();
  for (const c of d.sockets) c.close(1001, 'lock lost');
  d.server.closeAllConnections();
  await new Promise<void>((resolve) => { try { d.server.close(() => resolve()); } catch { resolve(); } });
  await d.shortQuestions.close().catch(() => {});
  const scripts = d.stopRunningScripts().catch(() => {});
  await d.sessions.shutdown(0, false).catch(() => {});
  await scripts;
  await d.connectors?.close().catch(() => {});
  await d.gateway.close().catch(() => {});
}


/** The orderly stop: what keeps a process, a timer or a file open is closed in the same order as before. */
export async function shutdown(d: ShutdownDeps): Promise<void> {
  // No short question in flight keeps a sealed session or writes after this.
  await d.shortQuestions.close();
  // The routines' scripts still running stop with everything they started, alongside the rest
  // of the closing; awaited before the routines are written, so their runs end as stopped.
  const scriptsStopped = d.stopRunningScripts().catch((e: unknown) => console.error('routine scripts:', e));
  for (const timer of d.trialTimers.values()) clearTimeout(timer);
  d.trialTimers.clear();
  d.localSignIn?.close();
  // A prepared restart under way is not what stops Battuta now: nothing of it is written nor run.
  d.restartPrep.stop();
  d.gate.stop();
  d.audit.stop();
  for (const t of d.timers) clearInterval(t);
  d.selfUpdate.stop();
  d.releaseCheck.stop();
  d.releaseUpdate.stop();
  d.sdkStore?.stop();
  d.terminals.killAll();
  for (const c of d.sockets) c.close(1001, 'stopping');
  await d.indexer.close().catch(() => {});
  await d.docs.stop().catch(() => {});
  await d.exporter.stop().catch(() => {});
  await scriptsStopped;
  // The script trials stopped with them finish their ending and let their worktrees go (a few
  // seconds at most: their processes are already gone).
  await Promise.race([Promise.allSettled([...d.scriptTrialRuns]), new Promise((r) => { const t = setTimeout(r, 5000); t.unref?.(); })]);
  await d.mail.stop();
  await d.routines.flush();
  await d.drafts.flush();
  await d.worktrees.flush();
  await d.owners.flush();
  await d.sessions.shutdown();
  await d.sessions.flush();
  // The last chat lines of ACP sessions, written before Battuta goes.
  await d.chatLog.flush().catch(() => {});
  // The proposals waiting, as the last change left them.
  await d.proposalFile.flush();
  d.proposalFile.close();
  await d.generated.idle();
  await d.historyStore.idle();
  // Tasks follows the sessions' events, and the stop publishes one (a launch given up, a session
  // removed): what it writes must land before the store goes.
  await d.tasks.flush();
  // The store's processes end before the extension that may own it.
  await d.dataStore?.close().catch((e: unknown) => console.error('data store:', e));
  // The extension's own close, once; a failure is logged and does not stop the rest (contract).
  try { await d.extension?.shutdown?.(); } catch (e) { console.error('extension shutdown:', e); }
  // The gateway first: a request in the gap must not start a connector that is being closed.
  await d.gateway.close();
  await d.connectors?.close();
  await new Promise<void>((resolve) => { d.server.closeAllConnections(); d.server.close(() => resolve()); });
}
