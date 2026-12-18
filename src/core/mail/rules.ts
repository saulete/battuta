import { domainToASCII } from 'node:url';
import type { MailAddress } from '../../shared/mail.ts';

/** What a message is, after the hard rules; `important` and `normal` are for the model later. */
export type MailCategory = 'important' | 'normal' | 'review' | 'list' | 'bulletin-manual' | 'notice' | 'service' | 'reply' | 'bounce' | 'spam' | 'spam-manual' | 'auth' | 'blocked' | 'self' | 'imported';

export interface MailBlockedSender { value: string; kind: 'address' | 'domain' }
/** A person's correction: an exact sender, promoted or degraded. */
export interface MailCorrection { value: string; important: boolean }

/** The person's hard-rule switches and list; the model and the corrections come later. */
export interface MailRuleSettings {
  auto: boolean;
  spam: boolean;
  auth: boolean;
  blocked: boolean;
  self: boolean;
  /** A `no-reply` that is not a list goes to the model as a service notice; off, it is a bulletin. */
  serviceToModel: boolean;
  /** «Gente a la que he escrito»: the person's own addresses written to, and their answered threads. */
  written: boolean;
  blockedSenders: MailBlockedSender[];
}

export const DEFAULT_MAIL_RULES: MailRuleSettings = {
  auto: true, spam: true, auth: true, blocked: true, self: true, serviceToModel: true, written: true, blockedSenders: [],
};

/** The addresses that make a thread known, split by what makes it known. */
export interface MailThreadPeople {
  /** The people who were part of a reply the person sent in this thread. */
  replied?: ReadonlySet<string>;
  /** The senders of the thread's own important messages, never an inherited one. */
  important?: ReadonlySet<string>;
}

/** The free rules of a message: someone the person wrote to, and a thread they answered or marked. */
export interface MailRuleKnown {
  written?: ReadonlySet<string>;
  /** Thread key → the people that thread already contains; a third party who cites it is not one. */
  threads?: ReadonlyMap<string, MailThreadPeople>;
}

export interface MailRuleInput {
  from: MailAddress | null;
  /** Lower-case names, in document order; the highest `Authentication-Results` with the account id wins. */
  headers: Record<string, string[]>;
  subject: string;
  folder: string;
  /** IMAP flags of the message: `\Junk` and `$Junk` mark spam without trusting the folder name. */
  flags?: string[];
  /** The parsed From shape: a group, or more than one mailbox in the header. */
  fromGroup?: boolean;
  fromCount?: number;
  /** The message's thread, for a thread the person answered or already made important. */
  threadKey?: string | null;
  account: { address: string; aliases: string[]; authservId?: string };
  settings: MailRuleSettings;
  corrections?: MailCorrection[];
  known?: MailRuleKnown;
}

/** The note of a message whose From had an aligned DMARC or DKIM pass from the account's authserv-id. */
export const FROM_VERIFIED = 'from:verified';

export interface MailRuleResult {
  category: MailCategory;
  rules: string[];
  /** The free rule that made it important, when one did: the row says which. */
  reason?: 'written' | 'thread-replied' | 'thread-important';
}

/** The categories that wait for the model: a normal message and a service notice. */
export function classifiesWithModel(category: MailCategory): boolean {
  return category === 'normal' || category === 'notice';
}

interface AuthResult { method: string; result: string; props: Map<string, string>; comments: string }
interface ParsedAuth { id: string; results: AuthResult[] }

/**
 * The rules of the mail, in the order they win: own and verified, blocked, authentication, spam,
 * automatic; then the person's own lines; then the free rules (someone they wrote to, a thread
 * they answered or made important); the model comes after, for what is still normal or a service
 * notice. A free rule needs an aligned pass of the sender's domain and, for a thread, a sender
 * who was already part of it; it never promotes a reply, a bounce, spam, auth or a blocked sender.
 *
 * The first two are final: nothing rescues a sender that failed the check or one the person
 * blocked, not even a correction or a known thread. «Automatic» is a bulletin, a service notice, a
 * reply or a bounce, each with its own way. A person's correction can move a list, a notice, a
 * reply, a bounce, spam or a normal message to `important`; it never rescues `auth` or `blocked`.
 * A negative correction stops there: the person's line wins over the free rules.
 *
 * A message is own only with an aligned DMARC or DKIM pass in the highest `Authentication-Results`
 * whose authserv-id is the account's. An own sender without that pass is `auth`, never `normal`,
 * unless the auth switch is off. Copies in Sent are not classified.
 */
export function applyMailRules(input: MailRuleInput): MailRuleResult {
  if (isSentFolder(input.folder)) return { category: 'normal', rules: [] };

  const from = addressOf(input.from);
  const own = from !== null && ownAddresses(input.account).has(from);
  const results = trustedResults(input);
  // A pass of the sender's own domain, from the account's trusted authserv-id: the free rules need
  // this, not merely the absence of an explicit failure.
  const aligned = from !== null && results !== null && hasAlignedPass(results, from);
  const verified = own && aligned;
  const suspicious = fromAnomaly(input);
  const matches: string[] = [];
  const notes: string[] = [];

  if (verified && !suspicious && input.settings.self) matches.push('self');
  if (input.settings.blocked && isBlocked(input)) matches.push('blocked');
  if (input.settings.auth) {
    if (suspicious || (own && !verified)) {
      matches.push('auth');
      if (own && !verified && !normalizeAuthserv(input.account.authservId ?? '')) notes.push('auth:no-authserv-id');
    } else if (!own && results !== null && authenticationFailed(results, from)) {
      matches.push('auth');
    }
    if (results !== null && dmarcPolicyNone(results) && !matches.includes('auth')) notes.push('dmarc-policy-none');
  }
  if (input.settings.spam && isSpam(input)) matches.push('spam');
  if (input.settings.auto) {
    const automatic = automaticKind(input);
    if (automatic) matches.push(automatic);
  }

  if (input.from?.name && /@[^\s@]+\.[^\s@]+/.test(input.from.name)) notes.push('display-name-address');
  // Kept with the message: a routine's send trusts its Reply-To on another domain only with this.
  if (aligned) notes.push(FROM_VERIFIED);

  const base = (matches[0] as MailCategory | undefined) ?? 'normal';
  // An unverified sender and a blocked one are final: no correction, known address or thread
  // rescues them, and they never reach the model.
  if (base === 'auth' || base === 'blocked') return { category: base, rules: [...matches, ...notes] };

  const correction = correctionFor(input.corrections ?? [], from);
  if (correction) {
    let category = base;
    if (correction.important && PROMOTABLE.has(category)) {
      category = 'important';
    } else if (!correction.important && (category === 'normal' || category === 'important')) {
      category = 'normal';
    }
    notes.push(correction.important ? 'correction:important' : 'correction:normal');
    return { category, rules: [...matches, ...notes] };
  }

  // The free rules come before the automatic ones: someone the person wrote to, or a thread they
  // answered or already made important, is important even if the message looks like a list. They
  // need an aligned pass of the sender's domain: a missing Authentication-Results, an account
  // without authserv-id or a `dmarc=fail (p=none)` never promotes anyone. A third party who only
  // cites the thread's Message-ID is not part of it and does not inherit.
  const people = input.threadKey ? input.known?.threads?.get(input.threadKey) : undefined;
  const replied = !!people && from !== null && people.replied?.has(from) === true;
  const importantThread = !!people && from !== null && people.important?.has(from) === true;
  const written = from !== null && input.known?.written?.has(from) === true;
  const knownThread = replied || importantThread;
  const free = input.settings.written && FREE_PROMOTABLE.has(base) && (knownThread || written);
  if (free && aligned) {
    const reason = replied ? 'thread-replied' : importantThread ? 'thread-important' : 'written';
    return { category: 'important', rules: [...matches, ...notes, `known:${reason}`], reason };
  }
  // It would have been promoted but the sender is not verified: say so for the log and leave it
  // on its normal path (the model still sees a normal message or a service notice).
  if (free && !aligned) notes.push('known:unverified');
  return { category: base, rules: [...matches, ...notes] };
}

/**
 * What a correction may promote. It never rescues `auth` or `blocked`: a rule cannot make a sender
 * that fails the check, or one the person blocked, look like a person. `self` is already theirs.
 */
const PROMOTABLE = new Set<MailCategory>(['normal', 'review', 'list', 'notice', 'service', 'reply', 'bounce', 'spam']);

/**
 * What the free rules may promote: normal mail, a list, a service notice. Not a reply or a bounce:
 * a person did not write those, so «someone I wrote to» does not make them important; they stay
 * Normal with their own reason. Not spam either: the server's own mark is not rescued by them.
 */
const FREE_PROMOTABLE = new Set<MailCategory>(['normal', 'list', 'notice', 'service']);

const SENT_FOLDERS = new Set([
  'sent', 'sent items', 'sent mail', 'sent messages', 'enviados', 'elementos enviados',
  '[gmail]/sent mail', '[gmail]/sent',
]);

export function isSentFolder(folder: string): boolean {
  return SENT_FOLDERS.has(folder.trim().toLowerCase());
}

/** Two `From`, none, a group, or several addresses: a sender that cannot be one verified person. */
function fromAnomaly(input: MailRuleInput): boolean {
  const values = input.headers['from'] ?? [];
  if (values.length !== 1 || !input.from) return true;
  if (input.fromGroup === true) return true;
  return (input.fromCount ?? 1) > 1;
}

function isBlocked(input: MailRuleInput): boolean {
  const from = addressOf(input.from);
  if (!from) return false;
  const at = from.lastIndexOf('@');
  const domain = asciiDomain(from.slice(at + 1));
  for (const entry of input.settings.blockedSenders) {
    if (entry.kind === 'address') {
      if (normalizeAddress(entry.value) === `${from.slice(0, at)}@${domain}`) return true;
      continue;
    }
    const blocked = asciiDomain(entry.value.trim().replace(/^@/, ''));
    if (!blocked) continue;
    if (domain === blocked || domain.endsWith(`.${blocked}`)) return true;
  }
  return false;
}

/** The highest `Authentication-Results` with the account's authserv-id; without one, nothing verifies. */
function trustedResults(input: MailRuleInput): AuthResult[] | null {
  const own = normalizeAuthserv(input.account.authservId ?? '');
  if (!own) return null;
  for (const header of input.headers['authentication-results'] ?? []) {
    const parsed = parseAuthResults(header);
    if (parsed && normalizeAuthserv(parsed.id) === own) return parsed.results;
  }
  return null;
}

function hasAlignedPass(results: AuthResult[], from: string): boolean {
  const domain = asciiDomain(from.slice(from.lastIndexOf('@') + 1));
  return results.some((r) => {
    if (r.result !== 'pass') return false;
    if (r.method === 'dmarc') return domainOf(r.props.get('header.from')) === domain;
    if (r.method === 'dkim') {
      return domainOf(r.props.get('header.d')) === domain || domainOf(r.props.get('header.i')) === domain;
    }
    return false;
  });
}

/** A dmarc or dkim fail exactly aligned with the From domain, unless an aligned pass says otherwise. */
function authenticationFailed(results: AuthResult[], from: string | null): boolean {
  if (!from) return true;
  const domain = asciiDomain(from.slice(from.lastIndexOf('@') + 1));
  if (hasAlignedPass(results, from)) return false;
  return results.some((r) => {
    if (r.result !== 'fail') return false;
    if (r.method === 'dmarc') {
      // A policy of none on a mailing list is not a reason to hide it: it stays normal, with a note.
      if (/\bp\s*=\s*none\b/i.test(r.comments)) return false;
      return domainOf(r.props.get('header.from')) === domain;
    }
    if (r.method === 'dkim') {
      // Without header.d there is no domain to align with the From; it is not a failure of it.
      return domainOf(r.props.get('header.d')) === domain;
    }
    // A loose `spf=fail` does not decide: a forwarded message can fail it and pass DMARC/DKIM.
    return false;
  });
}

function dmarcPolicyNone(results: AuthResult[]): boolean {
  return results.some((r) => r.method === 'dmarc' && r.result === 'fail' && /\bp\s*=\s*none\b/i.test(r.comments));
}

function isSpam(input: MailRuleInput): boolean {
  const flags = (input.flags ?? []).map((f) => f.toLowerCase());
  if (flags.includes('\\junk') || flags.includes('$junk')) return true;
  const folders = new Set([
    'junk', 'spam', 'bulk', 'junk email', 'junk e-mail', '[gmail]/spam', 'correo no deseado',
  ]);
  if (folders.has(input.folder.trim().toLowerCase())) return true;
  if (/^yes$/i.test(first(input.headers, 'x-spam-flag').trim())) return true;
  return /^yes\b/i.test(first(input.headers, 'x-spam-status').trim());
}

/**
 * What «automático» used to be, in the order that protects the useful mail:
 * - a delivery report is a bounce (`bounce`);
 * - a list or an unsubscribe link is a bulletin (`list`), never sent to the model;
 * - a `no-reply` that is not a list is a service notice (`notice`) and goes to the model when the
 *   person keeps that switch on; off, it is a bulletin with its own reason (`service`);
 * - an automatic reply is a reply (`reply`), normal with its reason;
 * - a `mailer-daemon`, `postmaster` or `bounces` sender is a bounce, after the list check, so a
 *   newsletter written by `bounces+123@` stays a bulletin;
 * - `Precedence: bulk|list|junk` without another signal is a bulletin;
 * - an `Auto-Submitted: auto-generated` that is not a reply (a bank notice, billing) is a service
 *   notice, never an automatic reply.
 *
 * The order is the point: a bank invoice from a `no-reply` with `Precedence: bulk` is a notice and
 * can be important, while a newsletter with a `List-Id` never leaves the bulletin.
 */
type AutomaticCategory = Extract<MailCategory, 'list' | 'notice' | 'service' | 'reply' | 'bounce'>;

function automaticKind(input: MailRuleInput): AutomaticCategory | null {
  const from = addressOf(input.from);
  const at = from ? from.lastIndexOf('@') : -1;
  const local = at > 0 ? from!.slice(0, at) : '';
  const submitted = first(input.headers, 'auto-submitted').trim().toLowerCase();
  const contentType = first(input.headers, 'content-type');
  if (/multipart\/report/i.test(contentType) || /message\/delivery-status/i.test(contentType)) return 'bounce';
  if (first(input.headers, 'list-id') || first(input.headers, 'list-unsubscribe')) return 'list';
  if (/^(?:no-?reply|do-?not-?reply|donotreply)(?:[+-].*)?$/i.test(local)) {
    return input.settings.serviceToModel ? 'notice' : 'service';
  }
  if (submitted === 'auto-replied' || submitted === 'auto-notified') return 'reply';
  if (first(input.headers, 'x-autoreply') || first(input.headers, 'x-autorespond')) return 'reply';
  if (/^(?:auto:|automatic reply|automatic response|out of office|fuera de la oficina|respuesta autom[áa]tica)/i.test(input.subject.trim())) return 'reply';
  if (/^(?:mailer-daemon|postmaster|bounces?)(?:[+-].*)?$/i.test(local)) return 'bounce';
  if (['bulk', 'list', 'junk'].includes(first(input.headers, 'precedence').trim().toLowerCase())) return 'list';
  if (submitted === 'auto-generated') return input.settings.serviceToModel ? 'notice' : 'service';
  if (submitted && submitted !== 'no') return 'reply';
  return null;
}

function correctionFor(corrections: MailCorrection[], from: string | null): MailCorrection | null {
  if (!from) return null;
  const normalized = normalizeAddress(from);
  return corrections.find((c) => normalizeAddress(c.value) === normalized) ?? null;
}

/** The account's own addresses, lower case: its address and every alias, the rule of «propio». */
export function ownAddresses(account: { address: string; aliases: string[] }): Set<string> {
  return new Set([account.address, ...account.aliases].map(normalizeAddress).filter(Boolean));
}

/**
 * One `Authentication-Results` into its authserv-id and resinfos. One scanner tracks quoted strings
 * (with `\x`) and nested comments (with `\x`) at the same time; a semicolon inside either does not
 * split a result. An unclosed quote or comment makes the whole header untrusted. Each resinfo's
 * method, result and properties are read together, so a fail for one domain cannot borrow a pass for
 * another and an attacker's text copied into a comment or a quoted value is never a result.
 */
export function parseAuthResults(header: string): ParsedAuth | null {
  const split = splitAuthHeader(header);
  if (!split) return null;
  const parts = split.parts;
  const id = parts.shift() ?? '';
  split.comments.shift();
  const results: AuthResult[] = [];
  for (const [i, part] of parts.entries()) {
    const one = parseResinfo(part, split.comments[i] ?? '');
    if (one) results.push(one);
  }
  if (!id) return null;
  return { id, results };
}

interface SplitAuth { parts: string[]; comments: string[] }

/**
 * Semicolons outside quotes and comments split the header. Comments are nested and may contain
 * quotes; quotes may contain escaped characters; `\)` inside a comment and `\"` inside a quote are
 * not closers. An unbalanced quote or comment returns null for the whole header.
 */
function splitAuthHeader(header: string): SplitAuth | null {
  const parts: string[] = [];
  const comments: string[] = [];
  let text = '';
  let comment = '';
  let quote = false;
  let depth = 0;
  let escaped = false;
  const pushComment = (): void => { comments[parts.length] = `${comments[parts.length] ?? ''}${comment} `; comment = ''; };
  for (const ch of header) {
    if (escaped) {
      if (depth > 0) comment += ch;
      else text += `\\${ch}`;
      escaped = false;
      continue;
    }
    if (ch === '\\') { escaped = true; continue; }
    if (depth > 0) {
      if (ch === '"') { quote = !quote; comment += ch; continue; }
      if (ch === '(' && !quote) { depth++; comment += ch; continue; }
      if (ch === ')' && !quote) {
        depth--;
        if (depth === 0) pushComment();
        else comment += ch;
        continue;
      }
      comment += ch;
      continue;
    }
    if (ch === '"') { quote = !quote; text += ch; continue; }
    if (quote) { text += ch; continue; }
    if (ch === '(') { depth = 1; comment = ''; continue; }
    if (ch === ')') return null;
    if (ch === ';') {
      parts.push(text.trim());
      text = '';
      comments[parts.length] = comments[parts.length] ?? '';
      continue;
    }
    text += ch;
  }
  if (quote || depth > 0 || escaped) return null;
  parts.push(text.trim());
  comments[parts.length] = comments[parts.length] ?? '';
  return { parts, comments };
}

/** `método[/versión] = resultado`, then properties separated by spaces. */
function parseResinfo(part: string, comments: string): AuthResult | null {
  let i = 0;
  const ws = (): void => { while (i < part.length && /\s/.test(part[i]!)) i++; };
  const name = (): string => {
    const start = i;
    while (i < part.length && /[A-Za-z0-9_-]/.test(part[i]!)) i++;
    return part.slice(start, i);
  };
  ws();
  const method = name();
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(method)) return null;
  if (part[i] === '/') {
    i++;
    if (!name()) return null;
  }
  ws();
  if (part[i] !== '=') return null;
  i++;
  ws();
  const result = name();
  if (!/^[A-Za-z][A-Za-z0-9_-]*$/.test(result)) return null;
  if (i < part.length && !/\s/.test(part[i]!)) return null;
  const props = new Map<string, string>();
  for (;;) {
    ws();
    if (i >= part.length) break;
    const start = i;
    while (i < part.length && /[A-Za-z0-9.-]/.test(part[i]!)) i++;
    const key = part.slice(start, i);
    if (!/^[A-Za-z][A-Za-z0-9.-]*$/.test(key)) return null;
    ws();
    if (part[i] !== '=') return null;
    i++;
    ws();
    let value = '';
    if (part[i] === '"') {
      i++;
      let closed = false;
      while (i < part.length) {
        const ch = part[i]!;
        if (ch === '\\') {
          if (i + 1 >= part.length) return null;
          value += part[i + 1];
          i += 2;
          continue;
        }
        if (ch === '"') { i++; closed = true; break; }
        value += ch;
        i++;
      }
      if (!closed) return null;
    } else {
      const begin = i;
      while (i < part.length && !/\s/.test(part[i]!)) i++;
      value = part.slice(begin, i);
      if (!value) return null;
    }
    if (i < part.length && !/\s/.test(part[i]!)) return null;
    props.set(key.toLowerCase(), value);
  }
  return { method: method.toLowerCase(), result: result.toLowerCase(), props, comments: comments.trim() };
}

/** RFC 8601 may add a version after the id (`mx.example 1`), and a domain may end in a dot. */
function normalizeAuthserv(value: string): string {
  let id = value.trim().toLowerCase().replace(/\.$/, '');
  const version = /^(.+?)\s+\d+$/.exec(id);
  if (version) id = version[1]!.replace(/\.$/, '');
  return id;
}

function first(headers: Record<string, string[]>, name: string): string {
  return headers[name]?.[0] ?? '';
}

function addressOf(a: MailAddress | null): string | null {
  return a?.address ? normalizeAddress(a.address) : null;
}

/** A mailbox with its domain in ASCII and both parts in lower case, the one address rule. */
export function normalizeAddress(value: string): string {
  const text = value.trim().toLowerCase();
  const at = text.lastIndexOf('@');
  if (at < 0) return text;
  return `${text.slice(0, at)}@${asciiDomain(text.slice(at + 1))}`;
}

function domainOf(value: string | undefined): string | null {
  if (!value) return null;
  const text = value.trim().replace(/^@/, '').toLowerCase();
  const at = text.lastIndexOf('@');
  return asciiDomain(at >= 0 ? text.slice(at + 1) : text) || null;
}

function asciiDomain(v: string): string {
  const lower = v.trim().toLowerCase();
  return domainToASCII(lower) || lower;
}
