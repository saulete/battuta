// A store process that takes a moment to say it is ready, as one does on a busy machine.
const DELAY_MS = 100;
const send = (m: unknown): void => { try { process.send?.(m); } catch { /* parent gone */ } };
process.on('message', (m: { type?: string; id?: number; task?: { type?: string } }) => {
  if (m.type === 'init') {
    setTimeout(() => send({ type: 'ready' }), DELAY_MS);
    return;
  }
  if (m.type === 'close' || m.task?.type === 'close') process.exit(0);
  send({ id: m.id, ok: true, result: null });
});
process.on('disconnect', () => process.exit(0));
