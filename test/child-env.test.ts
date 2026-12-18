import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Every program Battuta starts gets an environment it chose (spec 4): without one, Node passes
 * the whole of Battuta's, with BATTUTA_SECRET_* and BATTUTA_SECRETS_KEY. The few that must have
 * Battuta's own environment, or that choose theirs with nothing of it, are listed here with why.
 */
const ALLOWED: Record<string, string> = {
  // The update helper is Battuta itself, restarting: it needs its keys (exec.ts, withoutSecrets).
  'src/system/self-update.ts:spawn': 'the update helper restarts Battuta',
  // Its `start` step is Battuta itself, started again with its whole environment.
  'src/system/update-helper.ts:spawn': 'the update helper’s start of Battuta',
  // The version switch's helper restarts Battuta too.
  'src/system/release-switch.ts:spawn': 'the version switch’s helper restarts Battuta',
  // The app's icon starts or opens Battuta itself.
  'src/system/launcher.ts:spawn': 'the icon starts Battuta',
  // These receive the environment their callers made, already without the keys.
  'src/system/agent-process.ts:spawn': 'spec.env, made with agentEnv',
  'src/system/pty.ts:spawn': 'the terminal’s, made with personEnv',
  'src/system/run-script.ts:spawn': 'a routine script’s (personEnv) or apt-get’s (withoutSecrets)',
  'src/system/opencode-models.ts:execFile': 'opencodeListEnv’s, made from nothing',
  // The interpreter's version probe: an empty environment, with Windows's own folder at most.
  'src/system/python/runtime.ts:execFile': 'an empty environment, chosen by the probe',
  // The memory watch of a python step: `/bin/ps` reads nothing of the environment.
  'src/system/flow-step/run.ts:execFile': 'an empty environment, chosen by the memory probe',
};

const CALL = /(?<![.\w])(spawn|spawnSync|execFile|execFileSync|fork)\(/g;
/** The functions that take the keys out (exec.ts, claude-cli.ts, agent-process.ts; the update helper's own copy). */
const CLEAN = /\b(withoutSecrets|childEnv|personEnv|agentEnv)\(|\btoolEnv\b/;

async function files(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await files(p)));
    else if (p.endsWith('.ts')) out.push(p);
  }
  return out;
}

/** The text of the call's arguments, up to its closing parenthesis. */
function argsAt(text: string, open: number): string {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const c = text[i];
    if (c === '(' || c === '{' || c === '[') depth++;
    else if (c === ')' || c === '}' || c === ']') { depth--; if (depth === 0) return text.slice(open + 1, i); }
  }
  return text.slice(open + 1);
}

test('no program Battuta starts inherits its whole environment', async () => {
  const bad: string[] = [];
  for (const f of await files('src')) {
    const text = (await readFile(f, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/\/\/.*$/gm, (m) => ' '.repeat(m.length));
    for (const m of text.matchAll(CALL)) {
      // A definition or an import, not a call.
      const before = text.slice(Math.max(0, m.index - 30), m.index);
      if (/(function|async|import\s*\{[^}]*|private|public)\s*$/.test(before)) continue;
      const args = argsAt(text, m.index + m[0].length - 1);
      // Only an environment made by one of the four functions that take the keys out counts; any
      // other (a variable, `o.env` when the caller gave one, process.env) may be the whole of Battuta's.
      if (CLEAN.test(args)) continue;
      // A local made just before from one of them (`const e = { ...withoutSecrets(env), … }`).
      const local = /\benv\s*:\s*(\w+)\b|\benv\b(?=\s*[,}])/.exec(args);
      const name = local ? (local[1] ?? 'env') : null;
      if (name && new RegExp(`(?:const|let)\\s+${name}\\b[^=;]*=([^;]*)`).exec(text.slice(0, m.index))?.[1]?.match(CLEAN)) continue;
      const key = `${f.split('\\').join('/')}:${m[1]}`;
      if (key in ALLOWED) continue;
      bad.push(`${key} (line ${text.slice(0, m.index).split('\n').length})`);
    }
  }
  assert.deepEqual(bad, []);
});

test('the helpers that start Battuta again keep its keys: a version switch or an update never loses them', async () => {
  // They take the keys out of git and npm themselves (update-helper.ts, toolEnv); Battuta, started
  // again, needs BATTUTA_SECRETS_KEY and BATTUTA_SECRET_* to read what it saved.
  for (const f of ['src/system/release-switch.ts', 'src/system/self-update.ts']) {
    const text = await readFile(f, 'utf8');
    const at = text.search(/spawn\(process\.execPath, \[script/);
    assert.ok(at >= 0, f);
    assert.doesNotMatch(argsAt(text, text.indexOf('(', at)), /withoutSecrets|childEnv|agentEnv/, f);
  }
  const helper = await readFile('src/system/update-helper.ts', 'utf8');
  const start = helper.slice(helper.indexOf('spawn(file, args, { cwd: plan.checkout'));
  assert.ok(start.length > 0);
  assert.doesNotMatch(argsAt(start, start.indexOf('(')), /toolEnv/, 'its start of Battuta keeps the whole environment');
});

test('only routine scripts and the terminal get personEnv, the person’s whole environment: never a session or a tool', async () => {
  const uses: string[] = [];
  for (const f of await files('src')) {
    const text = await readFile(f, 'utf8');
    for (const m of text.matchAll(/\bpersonEnv\(/g)) {
      const line = text.slice(0, m.index).split('\n').length;
      if (!/export function personEnv/.test(text.slice(Math.max(0, m.index - 20), m.index + 10))) uses.push(`${f.split('\\').join('/')}:${text.split('\n')[line - 1]!.trim().slice(0, 60)}`);
    }
  }
  assert.equal(uses.length, 2, uses.join('\n'));
  // The routine scripts' one environment (their runs and their trials from the tab), and the terminal.
  assert.ok(uses.some((u) => u.startsWith('src/wiring/routines.ts:const routineScriptEnv = ')), 'the routine scripts');
  assert.ok(uses.some((u) => u.startsWith('src/wiring/server.ts:env: () => ({ ...personEnv(d.env')), 'the terminal');
  // Both say whether several people share the environment: then its keys stay out.
  const routines = await readFile('src/wiring/routines.ts', 'utf8');
  const server = await readFile('src/wiring/server.ts', 'utf8');
  assert.match(routines, /personEnv\(env, \{[^}]*shared: !onePerson[^}]*\}\)/, 'the routine scripts say it');
  // Their Python (a routine's script, a page's program) keeps its compiled cache in Battuta's data, never a project's `__pycache__`.
  assert.match(routines, /const routineScriptEnv = async \(\) => withPythonCache\(withScriptEnv\(personEnv\(/);
  assert.match(server, /personEnv\(d\.env, \{[^}]*shared: !d\.onePerson[^}]*\}\)/, 'the terminal says it');
  // Only a routine's run (wiring/routines.ts) and its trial (wiring/automation/trials.ts) use that environment,
  // each through runScript.
  const trials = await readFile('src/wiring/automation/trials.ts', 'utf8');
  for (const text of [routines, trials]) {
    assert.equal([...text.matchAll(/await routineScriptEnv\(\)/g)].length, 1);
    assert.equal([...text.matchAll(/runScript\([^;]*await routineScriptEnv\(\)/g)].length, 1);
  }
});
