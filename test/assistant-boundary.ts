/**
 * What the boundary test counts (spec 3): outside an assistant's translator (src/engine), no
 * code reads Claude Code's tool names or the fields of a tool's own input. It counts direct reads
 * of a tool input, the ways of taking it into a variable (an alias, destructuring), Claude Code's
 * input field names and its tool names; a read through a variable passed around is not seen.
 */
export const CLAUDE_TOOLS = ['Bash', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Read', 'Grep', 'Glob', 'LS', 'WebFetch', 'WebSearch', 'Task', 'Agent', 'TodoWrite', 'ExitPlanMode', 'EnterPlanMode', 'AskUserQuestion', 'KillShell', 'BashOutput', 'TaskOutput', 'Skill', 'ToolSearch', 'RemoteTrigger'];

export const RULES: { name: string; re: RegExp }[] = [
  { name: 'a Claude tool name', re: new RegExp(`(['"\`])(${CLAUDE_TOOLS.join('|')})\\1`, 'g') },
  // `x.input.y`, `x.input?.y`, `x.input!.y`, `x.input['y']`, `(x.input ?? {}) as …`, `x.input as …`, `inputOf(x)`.
  { name: 'a read of a tool input', re: /\.input\s*(\?\.|!\.|\.(?=[A-Za-z_$])|\[)|\(\s*[\w$.]+\.input\s*\?\?|\.input\s+as\b|\binputOf\(/g },
  // `const i = x.input;` and `const { command } = x.input`: the input taken into a variable to read.
  { name: 'a tool input taken into a variable', re: /(\b(const|let|var)\s+[\w$]+|\})\s*=\s*[\w$.]+\.input\s*(;|,|\n|$)/gm },
  { name: 'a Claude input field', re: /\b(old_string|new_string|file_path|notebook_path|subagent_type|dangerouslyDisableSandbox)\b/g },
];

/** The source without its comments, with its strings as written: what the read rules count. */
export interface Scanned {
  /** The source without comments, its strings as written. */
  code: string;
  /** The same without comments and with the text of strings emptied; the code inside `${…}` stays. */
  bare: string;
  /** The content of each whole string literal, in order; a template with `${…}` is not one. */
  strings: string[];
}

const REGEX_AFTER = '([{,;:=!&|?+-*%^~>';
const REGEX_WORDS = new Set(['return', 'typeof', 'case', 'in', 'of', 'new', 'delete', 'void', 'throw', 'do', 'else', 'yield', 'await', 'instanceof']);

/**
 * One pass over the source for both boundary tests. It leaves out comments; `code` keeps each
 * string as written (so a tool name or a field inside one is seen), while `bare` empties the text of
 * strings so that a translation key or a message is not read as code, and lists the whole strings.
 * The code inside a template's `${…}` is code. A `/` that opens a regular expression, a quote in a
 * regex or a JSX text with an apostrophe does not swallow the code that follows: an unclosed quote
 * on its line is text, not a string.
 */
export function scan(text: string): Scanned {
  let code = '';
  let bare = '';
  const strings: string[] = [];
  let i = 0;

  const blank = (s: string): string => s.replace(/[^\n]/g, ' ');
  const comment = (): boolean => {
    if (text[i] === '/' && text[i + 1] === '*') { const end = text.indexOf('*/', i + 2); i = end < 0 ? text.length : end + 2; return true; }
    if (text[i] === '/' && text[i + 1] === '/') { const end = text.indexOf('\n', i); i = end < 0 ? text.length : end; return true; }
    return false;
  };
  const lastCode = (): string => {
    const t = bare.trimEnd();
    const word = /([A-Za-z_$][\w$]*)$/.exec(t)?.[1];
    if (word && REGEX_WORDS.has(word)) return 'word';
    return t.at(-1) ?? '';
  };
  const simple = (q: string): void => {
    const start = i++;
    while (i < text.length && text[i] !== q) {
      if (text[i] === '\\') i++;
      else if (text[i] === '\n') break;
      i++;
    }
    const raw = text.slice(start, i);
    // A quote with no closing one on its line is text (a JSX apostrophe, say), not a string.
    if (text[i] !== q) { code += raw; bare += raw; return; }
    const content = text.slice(start + 1, i);
    strings.push(content);
    code += raw + q;
    bare += q + blank(content) + q;
    i++;
  };
  const template = (): void => {
    i++;
    code += '`';
    bare += '`';
    let content = '';
    let interpolated = false;
    while (i < text.length) {
      const c = text[i]!;
      if (c === '\\') { content += text.slice(i, i + 2); code += text.slice(i, i + 2); bare += '  '; i += 2; continue; }
      if (c === '`') { code += '`'; bare += '`'; i++; break; }
      if (c === '$' && text[i + 1] === '{') { interpolated = true; code += '${'; bare += '${'; i += 2; parse(true); continue; }
      content += c;
      code += c;
      bare += c === '\n' ? '\n' : ' ';
      i++;
    }
    if (!interpolated) strings.push(content);
  };
  const regex = (): boolean => {
    const prev = lastCode();
    if (!(prev === '' || prev === 'word' || REGEX_AFTER.includes(prev))) return false;
    let j = i + 1;
    let inClass = false;
    while (j < text.length) {
      const c = text[j]!;
      if (c === '\\') { j += 2; continue; }
      if (c === '\n') return false;
      if (c === '[') inClass = true;
      else if (c === ']') inClass = false;
      else if (c === '/' && !inClass) {
        const raw = text.slice(i, j + 1);
        code += raw;
        bare += blank(raw);
        i = j + 1;
        return true;
      }
      j++;
    }
    return false;
  };
  const parse = (untilBrace: boolean): void => {
    let depth = 0;
    while (i < text.length) {
      if (comment()) continue;
      const c = text[i]!;
      if (untilBrace && c === '}' && depth === 0) { code += '}'; bare += '}'; i++; return; }
      if (c === '{') { depth++; code += c; bare += c; i++; continue; }
      if (c === '}') { depth--; code += c; bare += c; i++; continue; }
      if (c === '"' || c === "'") { simple(c); continue; }
      if (c === '`') { template(); continue; }
      if (c === '/' && regex()) continue;
      code += c; bare += c; i++;
    }
  };
  parse(false);
  return { code, bare, strings };
}

/** The code without its comments, its strings kept as they are (the read rules count them). */
export function codeOf(text: string): string {
  return scan(text).code;
}

export function countReads(text: string): number {
  const code = scan(text).code;
  return RULES.reduce((n, r) => n + (code.match(r.re)?.length ?? 0), 0);
}

/**
 * Outside an assistant's translator (src/engine) and the assistants' own table
 * (src/shared/assistants.ts), nothing decides by an assistant's name (spec 5, CONTRIBUTING «Battuta
 * does it, not one assistant»): a third assistant must not fall into another's branch. What still
 * does is counted by file, and the count only goes down.
 *
 * A name is counted when a whole string is it (`'opencode'`, not `opencodeVersion`, nor a name
 * quoted inside a message). A switch is an identifier with the assistant and a switch word in it;
 * a field is `.opencode`, `.claudeCode` or `.claude`, and a key written without quotes (`{ opencode }`,
 * `const { claudeCode } = s`).
 */
export const ASSISTANT_NAMES = ['claude-code', 'opencode'] as const;
const SWITCH_WORDS = 'OffProblem|Ready|NotReady|Available|Now|Chosen|Supported|Too|Noexec|Coming|Forced|Present|Plan|Provider|Only|Folders|Limits|Ref|Session|Problem';
export const ASSISTANT_RULES: { name: string; re: RegExp }[] = [
  { name: 'an assistant switch', re: new RegExp(`\\b(?:alsoOpencode|serves(?:Claude|Opencode)|is(?:Claude|Opencode)(?:Ref|Session)|set(?:ClaudeCode|Opencode)On|tryOpencodeOpen|providerOpencodeOnly|readsClaudeFolders|limitHoldsClaude|onClaudePlan|spendsClaudePlan|(?:claude|Claude|opencode|Opencode)\\w*(?:(?<!Turn)(?:On|Off)|${SWITCH_WORDS}))\\b`, 'g') },
  { name: 'an assistant field or key', re: /\.\s*(?:claudeCode|opencode|claude)\b|[;{,\n]\s*(?:claudeCode|opencode|claude)\s*\??\s*:|\{\s*(?:claudeCode|opencode|claude)\s*(?=[,}])|,\s*(?:claudeCode|opencode|claude)\s*\}/g },
];

export function countAssistantNames(text: string): number {
  const scanned = scan(text);
  const names = scanned.strings.filter((s) => (ASSISTANT_NAMES as readonly string[]).includes(s)).length;
  return names + ASSISTANT_RULES.reduce((n, r) => n + (scanned.bare.match(r.re)?.length ?? 0), 0);
}
