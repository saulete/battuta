/**
 * What a wheel says it needs (`Requires-Dist` in its METADATA, PEP 508): the name of each
 * dependency and whether its marker holds on the system the flow runs on. A dependency of an extra
 * (`extra == "…"`) is never needed: Battuta installs no extras. A marker it cannot read, or a
 * comparison it cannot decide, counts as holding: the dependency must be declared, which is the
 * safe side (the flow is refused with a clear message, never run without what it needs).
 */

/** The values of the markers for the system a flow runs on and Battuta's Python. */
export type MarkerEnv = Record<string, string>;

/** The markers' values for a system of Battuta's (`darwin-arm64`…) and a Python version (`3.13.1`). */
export function markerEnv(platform: string, pythonVersion: string): MarkerEnv {
  const [os, arch] = platform.split('-') as [string, string];
  const machine = os === 'windows' ? (arch === 'arm64' ? 'ARM64' : 'AMD64') : os === 'linux' ? (arch === 'arm64' ? 'aarch64' : 'x86_64') : (arch === 'arm64' ? 'arm64' : 'x86_64');
  const minor = pythonVersion.split('.').slice(0, 2).join('.');
  return {
    os_name: os === 'windows' ? 'nt' : 'posix',
    sys_platform: os === 'windows' ? 'win32' : os,
    platform_system: os === 'windows' ? 'Windows' : os === 'darwin' ? 'Darwin' : 'Linux',
    platform_machine: machine,
    platform_python_implementation: 'CPython',
    implementation_name: 'cpython',
    python_version: minor,
    python_full_version: pythonVersion,
    implementation_version: pythonVersion,
  };
}

/** The name a `Requires-Dist` line names, or null when it names none. */
export function requirementName(line: string): string | null {
  return /^\s*([A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?)/.exec(line)?.[1] ?? null;
}

/** Whether the dependency of a `Requires-Dist` line is needed on this system. */
export function needed(line: string, env: MarkerEnv): boolean {
  const at = line.indexOf(';');
  if (at < 0) return true;
  try { return evaluate(line.slice(at + 1), env); } catch { return true; }
}

type Tok = { k: 'str' | 'id' | 'op' | '(' | ')'; v: string };

function tokens(text: string): Tok[] {
  const out: Tok[] = [];
  const re = /\s*(?:(\()|(\))|'([^']*)'|"([^"]*)"|(===|==|!=|<=|>=|~=|<|>)|(not\s+in\b)|([A-Za-z_][A-Za-z0-9_.]*))/y;
  let i = 0;
  while (i < text.length) {
    if (/^\s*$/.test(text.slice(i))) break;
    re.lastIndex = i;
    const m = re.exec(text);
    if (!m) throw new Error('marker');
    i = re.lastIndex;
    if (m[1]) out.push({ k: '(', v: '(' });
    else if (m[2]) out.push({ k: ')', v: ')' });
    else if (m[3] !== undefined || m[4] !== undefined) out.push({ k: 'str', v: m[3] ?? m[4]! });
    else if (m[5]) out.push({ k: 'op', v: m[5] });
    else if (m[6]) out.push({ k: 'op', v: 'not in' });
    else if (m[7] === 'in') out.push({ k: 'op', v: 'in' });
    else out.push({ k: 'id', v: m[7]! });
  }
  return out;
}

const VERSION_KEYS = new Set(['python_version', 'python_full_version', 'implementation_version']);

const parts = (v: string): number[] | null => (/^\d+(\.\d+)*$/.test(v) ? v.split('.').map(Number) : null);
function cmp(a: number[], b: number[]): number {
  for (let i = 0; i < Math.max(a.length, b.length); i++) { const d = (a[i] ?? 0) - (b[i] ?? 0); if (d) return d; }
  return 0;
}

/** One comparison; null when it cannot be decided. */
function compare(key: string, op: string, value: string, env: MarkerEnv, keyLeft: boolean): boolean | null {
  const have = env[key];
  if (have === undefined) return null;
  if (op === 'in' || op === 'not in') {
    const inside = keyLeft ? value.includes(have) : have.includes(value);
    return op === 'in' ? inside : !inside;
  }
  if (VERSION_KEYS.has(key)) {
    if ((op === '==' || op === '!=') && value.endsWith('.*')) {
      const p = parts(value.slice(0, -2));
      const h = parts(have);
      if (!p || !h) return null;
      const same = p.every((n, i) => h[i] === n);
      return op === '==' ? same : !same;
    }
    const a = parts(keyLeft ? have : value);
    const b = parts(keyLeft ? value : have);
    if (!a || !b) return null;
    const c = cmp(a, b);
    if (op === '~=') return c >= 0 && cmp(a.slice(0, b.length - 1), b.slice(0, -1)) === 0;
    return op === '==' || op === '===' ? c === 0 : op === '!=' ? c !== 0 : op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c >= 0;
  }
  if (op === '==' || op === '===') return have === value;
  if (op === '!=') return have !== value;
  return null;
}

/** A marker read by its grammar: `or` of `and` of comparisons and parentheses. */
function evaluate(text: string, env: MarkerEnv): boolean {
  const t = tokens(text);
  let i = 0;
  const atom = (): boolean => {
    const tok = t[i];
    if (!tok) throw new Error('marker');
    if (tok.k === '(') {
      i++;
      const v = or();
      if (t[i]?.k !== ')') throw new Error('marker');
      i++;
      return v;
    }
    const left = t[i++];
    const op = t[i++];
    const right = t[i++];
    if (!left || !op || !right || op.k !== 'op' || (left.k !== 'str' && left.k !== 'id') || (right.k !== 'str' && right.k !== 'id')) throw new Error('marker');
    const keyLeft = left.k === 'id';
    const key = keyLeft ? left.v : right.v;
    const value = keyLeft ? right.v : left.v;
    // An extra is never installed: what only an extra needs is not needed.
    if (key === 'extra') return false;
    return compare(key, op.v, value, env, keyLeft) ?? true;
  };
  const and = (): boolean => {
    let v = atom();
    while (t[i]?.k === 'id' && t[i]!.v === 'and') { i++; const r = atom(); v = v && r; }
    return v;
  };
  const or = (): boolean => {
    let v = and();
    while (t[i]?.k === 'id' && t[i]!.v === 'or') { i++; const r = and(); v = v || r; }
    return v;
  };
  const v = or();
  if (i !== t.length) throw new Error('marker');
  return v;
}
