// An extension's launcher for tests: contract 2's three optional methods, as the same
// user. It starts the program it is given, writes each start down (what it got, never the key) and keeps
// its table of live assistants in a file, so another Battuta process can ask it too. Its audit lines go
// to a file. EXT_NO_HOME: no prepareAgentHome. EXT_FAIL: its spawnAgent fails, quoting the key it got (the core must never show it).
// EXT_SAME_TREE: it says its assistants see Battuta's files at the same paths.
// EXT_HANG_HOME: its prepareAgentHome never answers. EXT_SLOW_SPAWN=<ms>: its spawnAgent answers that late.
import { spawn } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export async function createExtension(ctx) {
  const env = ctx.env;
  const me = { id: env.EXT_ID, name: env.EXT_ID };
  const alivePath = join(env.EXT_SHARED, 'alive.json');
  const readAlive = () => { try { return existsSync(alivePath) ? JSON.parse(readFileSync(alivePath, 'utf8')) : {}; } catch { return {}; } };
  // The test may have removed its temporary folder while this child was ending: that is not a failure.
  const setAlive = (ref, v) => { try { writeFileSync(alivePath, JSON.stringify({ ...readAlive(), [ref]: v })); } catch { /* the test is over */ } };
  let n = 0;
  return {
    // 4 unless a test says otherwise: 4 is the one that starts a connector (`purpose: 'connector'`);
    // 3 is the data store's and does not know it.
    contract: Number(env.EXT_CONTRACT ?? 4),
    tenancy: {
      identity: { current: () => me },
      data: { forPrincipal: () => env.EXT_HOME },
      launcher: {
        launch: async () => ({ code: 0 }),
        spawnAgent: async (p, spec) => {
          const key = JSON.parse(spec.env.OPENCODE_CONFIG_CONTENT ?? '{}')?.provider?.openai?.options?.apiKey ?? null;
          try { appendFileSync(join(env.EXT_SHARED, 'spawns.jsonl'), JSON.stringify({ person: p.id, program: spec.program, args: spec.args, cwd: spec.cwd, label: spec.label, purpose: spec.purpose, enclosed: spec.enclosed, enclosedNetwork: spec.enclosedNetwork, envNames: Object.keys(spec.env).sort(), keyInEnv: !!key, xdgConfig: spec.env.XDG_CONFIG_HOME, gitConfig: Array.from({ length: Number(spec.env.GIT_CONFIG_COUNT ?? 0) }, (_, i) => [spec.env[`GIT_CONFIG_KEY_${i}`], spec.env[`GIT_CONFIG_VALUE_${i}`]]), signal: !!spec.signal }) + '\n'); } catch { /* the test is over */ }
          if (env.EXT_SLOW_SPAWN) await new Promise((r) => setTimeout(r, Number(env.EXT_SLOW_SPAWN)));
          // EXT_FAIL=detail: its message also carries a mail and a key it read elsewhere, written «API key: …».
          if (env.EXT_FAIL === 'detail') throw new Error('could not start for ana@example.com, API key: abcd1234efgh5678');
          if (env.EXT_FAIL) throw new Error(`could not start, key was ${key}`);
          const child = spawn(spec.program, spec.args, { cwd: spec.cwd, env: spec.env, stdio: ['pipe', 'pipe', 'pipe'] });
          const ref = `${env.EXT_ID}:${++n}:${child.pid}`;
          setAlive(ref, true);
          const exited = new Promise((r) => child.once('exit', (code, signal) => { setAlive(ref, false); r({ code, signal }); }));
          return { stdin: child.stdin, stdout: child.stdout, stderr: child.stderr, ref, pid: child.pid, exited, kill: (s) => { try { child.kill(s ?? 'SIGTERM'); } catch {} } };
        },
        agentAlive: async (ref) => readAlive()[ref],
        ...(env.EXT_SAME_TREE ? { sameFileTree: true } : {}),
        ...(env.EXT_ENCLOSURE ? { enclosure: JSON.parse(env.EXT_ENCLOSURE) } : {}),
        // EXT_NO_HOME: a launcher without this method (the folders stay Battuta's user's).
        ...(env.EXT_NO_HOME ? {} : { prepareAgentHome: async (p, dir) => {
          if (env.EXT_HANG_HOME) await new Promise(() => {});
          for (const d of ['data', 'state', 'cache', 'tmp', 'home']) { mkdirSync(join(dir, d), { recursive: true, mode: 0o700 }); chmodSync(join(dir, d), 0o700); }
          for (const d of ['config', 'system']) { mkdirSync(join(dir, d), { recursive: true }); chmodSync(join(dir, d), 0o2750); }
          return { uid: process.getuid(), gid: Number(env.EXT_GID ?? process.getgid()) };
        } }),
      },
      audit: { record: (e) => { try { appendFileSync(join(env.EXT_SHARED, 'audit.jsonl'), JSON.stringify(e) + '\n'); } catch { /* the test is over */ } } },
    },
    // Signed in with battuta open's code: the core's own person, as the contract asks.
    auth: { people: async (req) => (req.headers['x-battuta-session'] ? me : null), onePersonSignIn: true },
  };
}
