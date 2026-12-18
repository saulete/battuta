import type { Word } from './shell-words.ts';
import { allInside, inside, isOption, type At } from './at.ts';

/**
 * The programs that write, move or delete files, as «Confiar en lo que hago en mi ordenador» reads them
 * (command.ts): each path they name must be inside the places it works in, and never an assistant's
 * configuration, git's folder or an environment file, also when an option names it (`-t.claude`,
 * `--target-directory=…`, `curl -o`, `sort -o`). What writes names Battuta cannot see beforehand (an
 * archive unpacked, a patch applied, a download that takes the server's name) asks; emptying the trash
 * always asks.
 */

export const DELETERS = new Set(['rm', 'rmdir', 'unlink', 'shred', 'srm', 'rimraf', 'del', 'erase', 'rd', 'remove-item', 'trash', 'trash-put', 'gio']);
export const EMPTIES_TRASH = new Set(['trash-empty', 'rmtrash']);
export const WRITERS = new Set(['mv', 'cp', 'ln', 'install', 'rsync', 'tee', 'touch', 'mkdir', 'truncate', 'chmod', 'chown', 'chgrp', 'dd', 'patch', 'tar', 'unzip', 'ditto']);

const looksRemote = (t: string) => /^[^/\\]*[^/\\:]:/.test(t) && !/^[A-Za-z]:[\\/]/.test(t);
const UNKNOWN: Word = { text: '', unknown: true };
/** `-t DIR` attached (`cp -t.claude x`): the folder it writes into. */
const TARGET_ATTACHED = new Set(['cp', 'mv', 'ln', 'install']);

/** Whether it unpacks or applies names it does not show: tar extracting, unzip, ditto -x, patch. */
function unpacks(name: string, args: Word[]): boolean {
  const t = args.map((w) => w.text);
  if (name === 'tar') return t.some((x, i) => /^--(extract|get)$/.test(x) || (/^-[a-zA-Z]*x/.test(x) && !x.startsWith('--')) || (i === 0 && /^[A-Za-z]*x[A-Za-z]*$/.test(x)));
  if (name === 'unzip') return !t.some((x) => /^-[a-zA-Z]*[ltvpcZz]/.test(x) && !x.startsWith('--'));
  if (name === 'ditto') return t.includes('-x');
  if (name === 'patch') return !t.includes('--dry-run');
  return false;
}

/** Whether a program that writes or deletes asks; undefined for any other program. `firsts`: its words that are not options. */
export function writesAsk(name: string, args: Word[], firsts: string[], at: At): boolean | undefined {
  if (name === 'gio') return firsts[0] === 'trash' && (args.some((w) => w.text === '--empty') || !allInside(args.slice(1), at, 'write'));
  if (name === 'trash' && args.some((w) => w.text === '-e' || w.text === '--empty' || w.text === 'empty')) return true;
  if (DELETERS.has(name)) return !firsts.length || !allInside(args, at, 'write');
  // tar runs another program with these (a checkpoint's action, a command per file, a compressor).
  if (name === 'tar' && args.some((w) => /^--(checkpoint-action|to-command|use-compress-program|info-script|new-volume-script|rsh-command|rmt-command)/.test(w.text) || /^-[a-zA-Z]*[IF]/.test(w.text))) return true;
  if (name === 'rsync' && args.some((w) => looksRemote(w.text))) return true;
  if (unpacks(name, args)) return true;
  if (TARGET_ATTACHED.has(name) && args.some((w) => { const m = /^-[a-zA-Z]*t(.+)$/.exec(w.text); return !!m && !w.text.startsWith('--') && !inside({ text: m[1]!, unknown: w.unknown }, at, 'write'); })) return true;
  if (WRITERS.has(name)) return !allInside(args, at, 'write');
  if ((name === 'sort' || name === 'uniq') && !outputInside(name, args, at)) return true;
  if ((name === 'curl' || name === 'wget') && !downloadInside(name, args, at)) return true;
  return undefined;
}

/** `sort -o FILE` and `uniq IN OUT`: the file they write, inside. */
function outputInside(name: string, args: Word[], at: At): boolean {
  if (name === 'uniq') {
    const words: Word[] = [];
    for (let i = 0; i < args.length; i++) {
      if (['-f', '-s', '-w', '--skip-fields', '--skip-chars', '--check-chars'].includes(args[i]!.text)) { i++; continue; }
      if (!isOption(args[i]!)) words.push(args[i]!);
    }
    return !words[1] || inside(words[1], at, 'write');
  }
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    const t = w.text;
    const out = t === '-o' || t === '--output' || (/^-[a-zA-Z]*o$/.test(t) && !t.startsWith('--')) ? args[++i] ?? UNKNOWN
      : t.startsWith('--output=') ? { text: t.slice(9), unknown: w.unknown }
        : /^-o(.+)$/.test(t) ? { text: t.slice(2), unknown: w.unknown } : null;
    if (out && !inside(out, at, 'write')) return false;
  }
  return true;
}

/** The name a download takes from its address (`curl -O`, `wget` with no `-O`): the last part of its path. */
const urlName = (u: string) => { try { return decodeURIComponent(new URL(u).pathname.split('/').pop() ?? ''); } catch { return ''; } };

/**
 * Where curl or wget write: `-o`/`-O` (attached too), `--output=`, a folder (`--output-dir`, `-P`), or
 * the address's own name; every target inside. A name the server gives (`-J`, `--content-disposition`)
 * or many (`wget -r`) asks.
 */
function downloadInside(name: string, args: Word[], at: At): boolean {
  const targets: Word[] = [];
  let dir = '';
  let ownName = name === 'wget';
  const curl = name === 'curl';
  for (let i = 0; i < args.length; i++) {
    const w = args[i]!;
    const t = w.text;
    const next = () => args[++i] ?? UNKNOWN;
    const value = (cut: number) => ({ text: t.slice(cut), unknown: w.unknown });
    if (curl) {
      if (t === '-o' || t === '--output') targets.push(next());
      else if (t.startsWith('--output=')) targets.push(value(9));
      else if (t === '--output-dir') dir = next().text;
      else if (t.startsWith('--output-dir=')) dir = t.slice(13);
      else if (/^--remote-name(-all)?$/.test(t)) ownName = true;
      else if (t === '--remote-header-name') return false;
      else if (/^-[a-zA-Z]/.test(t) && !t.startsWith('--')) {
        const letters = /^-([a-zA-Z]*)/.exec(t)![1]!;
        if (letters.includes('J')) return false;
        if (letters.includes('O')) ownName = true;
        const o = t.indexOf('o');
        if (o > 0 && o <= letters.length) targets.push(o + 1 < t.length ? value(o + 1) : next());
      }
      continue;
    }
    if (t === '-O' || t === '-o' || t === '-a') { const v = next(); if (v.text !== '-') targets.push(v); if (t === '-O') ownName = false; }
    else if (/^--(output-document|output-file|append-output)=/.test(t)) { targets.push(value(t.indexOf('=') + 1)); if (t.startsWith('--output-document')) ownName = false; }
    else if (/^-[Ooa]./.test(t)) { targets.push(value(2)); if (t[1] === 'O') ownName = false; }
    else if (t === '-P') dir = next().text;
    else if (t.startsWith('--directory-prefix=')) dir = t.slice(19);
    else if (/^-[a-zA-Z]*[rmxe]/.test(t) && !t.startsWith('--') || /^--(recursive|mirror|force-directories|content-disposition|trust-server-names|execute)/.test(t)) return false;
  }
  if (ownName) for (const w of args) if (/^[a-z]+:\/\//i.test(w.text)) targets.push({ text: urlName(w.text) || '', unknown: w.unknown || !urlName(w.text) });
  return targets.every((w) => w.unknown ? false : inside(dir ? { text: `${dir}/${w.text}`, unknown: false } : w, at, 'write'));
}
