import assert from 'node:assert/strict';
import test from 'node:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * Only `src/core/mail/service/sending.ts` holds the `MailSender`: it makes it and never hands it out.
 * Any other piece that reached `send.ts`'s sender (by name, `import *`, a re-export or a dynamic
 * `import()`) could send without the gate, its audit line and its copy in Sent; the tool that leaves
 * drafts for a session or a flow gets only the function that leaves one.
 */
const ROOT = join(import.meta.dirname, '..');
const OWNER = 'src/core/mail/service/sending.ts';
const DEFINES = 'src/core/mail/send.ts';

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' ? [] : files(p);
    return /\.(?:ts|tsx|mts|js|mjs)$/.test(e.name) ? [p] : [];
  });
}

/** Every import or re-export of a module whose path ends in `send.ts`, with what it takes. */
function sendImports(source: string): { what: string; dynamic: boolean }[] {
  const out: { what: string; dynamic: boolean }[] = [];
  const fromSend = /(?:import|export)\s+(type\s+)?([^;]*?)\s+from\s+['"]([^'"]*\/send(?:\.ts)?)['"]/gs;
  for (const m of source.matchAll(fromSend)) out.push({ what: m[2]!.trim(), dynamic: false });
  const dynamic = /import\s*\(\s*(['"`])([^'"`]*\/send(?:\.ts)?)\1\s*\)/g;
  for (const m of source.matchAll(dynamic)) out.push({ what: m[2]!, dynamic: true });
  // A computed dynamic import naming send.ts in a string next to it is refused too.
  const computed = /import\s*\(\s*[^'"`\s)][^)]*\)/g;
  if (/['"`][^'"`]*\/send(?:\.ts)?['"`]/.test(source)) for (const m of source.matchAll(computed)) out.push({ what: m[0], dynamic: true });
  return out;
}

const reaches = (i: { what: string; dynamic: boolean }): boolean => i.dynamic || /\bMailSender\b/.test(i.what) || /\*/.test(i.what);

test('no piece outside service/sending.ts imports the MailSender (static, type, namespace, re-export or dynamic)', () => {
  const offenders: string[] = [];
  for (const file of [...files(join(ROOT, 'src')), ...files(join(ROOT, 'web', 'src'))]) {
    const rel = relative(ROOT, file).split(sep).join('/');
    if (rel === OWNER || rel === DEFINES) continue;
    for (const i of sendImports(readFileSync(file, 'utf8'))) if (reaches(i)) offenders.push(`${rel}: ${i.what}`);
  }
  assert.deepEqual(offenders, []);
});

test('the owner does import it, and the check sees every way in', () => {
  assert.ok(sendImports(readFileSync(join(ROOT, OWNER), 'utf8')).some(reaches), 'sending.ts is where the sender is');
  const caught = [
    "import { MailSender } from '../send.ts';",
    "import type { MailSender } from './send.ts';",
    "import * as s from './mail/send.ts';",
    "export { MailSender } from './send.ts';",
    "const m = await import('../send.ts');",
    "const p = '../send.ts'; await import(p);",
  ];
  for (const line of caught) assert.ok(sendImports(line).some(reaches), line);
  assert.ok(!sendImports("import { MailSendError, type MailSendMessage } from '../send.ts';").some(reaches), 'the errors and types are free to use');
});
