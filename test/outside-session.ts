import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * A session brought from the terminal or the IDE (spec 6): its routine proposal waits among the
 * pending ones, never in a normal session's draft. The tests that check that path seed one here.
 */
export const outsideRecord = (id: string, cwd: string, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, projectPath: cwd, cwd, name: 'Fuera', nameSource: 'first-message', assistant: 'claude-code', permissionMode: 'default',
  status: 'open', origin: 'adopted', totalCostUsd: 0, createdAt: 1, updatedAt: 2, ...over,
});

export async function seedOutsideSessions(home: string, list: { id: string; cwd: string; over?: Record<string, unknown> }[]): Promise<void> {
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'sessions.json'), JSON.stringify({ version: 1, sessions: list.map((x) => outsideRecord(x.id, x.cwd, x.over)) }));
}

export async function seedOutsideSession(home: string, cwd: string, id: string, over: Record<string, unknown> = {}): Promise<string> {
  await seedOutsideSessions(home, [{ id, cwd, over }]);
  return id;
}
