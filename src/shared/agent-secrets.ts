/**
 * The keys of an assistant's start: they go only in its environment. A start with one in
 * its arguments, its folder or its label is refused before any launcher sees it (a tripwire: the rule
 * is that the core only ever puts keys in the environment), and whatever is shown of a start (its error,
 * its error output) has them taken out.
 */

/** Values shorter than this are not taken for keys (they would match by chance). */
const MIN = 8;
const KEY_NAME = /(?:^|_)(?:API_KEY|KEY|TOKEN|SECRET|PASSWORD)$/i;

/** The keys a start carries: OpenCode's providers' keys in its configuration, and key-like variables. */
export function secretsOf(env: Record<string, string>): string[] {
  const out = new Set<string>();
  for (const [k, v] of Object.entries(env)) if (KEY_NAME.test(k) && v.length >= MIN) out.add(v);
  try {
    const c = JSON.parse(env.OPENCODE_CONFIG_CONTENT ?? '{}') as { provider?: Record<string, { options?: { apiKey?: unknown } }> };
    for (const p of Object.values(c.provider ?? {})) {
      const key = p?.options?.apiKey;
      if (typeof key === 'string' && key.length >= MIN) out.add(key);
    }
  } catch { /* not JSON: nothing in it */ }
  return [...out];
}

/** Where outside the environment a key shows up, or null. */
export function secretOutsideEnv(spec: { program: string; args: string[]; cwd: string; label: string }, secrets: readonly string[]): 'program' | 'args' | 'cwd' | 'label' | null {
  const has = (s: string) => secrets.some((k) => k.length >= MIN && s.includes(k));
  if (has(spec.program)) return 'program';
  if (spec.args.some(has)) return 'args';
  if (has(spec.cwd)) return 'cwd';
  if (has(spec.label)) return 'label';
  return null;
}

/**
 * The start of an assistant's process, as given, or refused (`agent-key-outside-env`, with `where`)
 * when a key of its environment shows up in its program, arguments, folder or label: the arguments
 * of a process are readable by every user of the machine. Every OpenCode session starts through here,
 * with an extension's launcher or without. Claude Code's process is started by its SDK: there the same
 * rule is kept by sending the MCP servers over stdin (sdk-engine.ts), and a test checks its arguments.
 */
export function keysOnlyInEnv<S extends { program: string; args: readonly string[]; cwd: string; label: string; env: Record<string, string> }>(spec: S): S {
  const where = secretOutsideEnv({ ...spec, args: [...spec.args] }, secretsOf(spec.env));
  if (where) throw Object.assign(new Error('agent-key-outside-env'), { where });
  return spec;
}

/** The text with every key replaced by «***». */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  // Also as it shows inside quoted JSON (a key with «"» or «\\»).
  for (const k of secrets) if (k.length >= MIN) for (const form of new Set([k, JSON.stringify(k).slice(1, -1)])) out = out.split(form).join('***');
  return out;
}
