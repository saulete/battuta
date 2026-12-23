import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { mac, safeEqual } from '../auth.ts';
import { sendJson, HttpError, type Route } from '../http.ts';
import type { MailService } from '../../core/mail/index.ts';
import { bodyDoc, MAIL_BODY_POLICY, MailAccountError, MailSettingsError, MailMoveError, MailActionError, MailSummaryError, MailSearchError } from '../../core/mail/index.ts';
import { MailAttachmentError } from '../../shared/mail-attachments.ts';
import type { MailInboxFilter } from '../../shared/mail.ts';
import { Empty, mailWriteRoutes } from './mail-write.ts';
import { mailRelocateRoutes } from './mail-relocate.ts';
import { mailTagRoutes } from './mail-tags.ts';
import { mailFilterRoutes } from './mail-filters.ts';
import { mailRoutineSendRoutes } from './mail-routine-send.ts';

const Filter = z.enum(['important', 'all', 'normal', 'bulletin', 'spam', 'archived', 'discarded', 'sent', 'flagged', 'everywhere', 'folder', 'tag']);
/** «Buscar»: the text and the view it searches, never a page of its own. */
const SearchScope = z.object({
  filter: Filter.default('important'),
  account: z.string().min(1).max(100).optional(),
  folder: z.string().min(1).max(255).optional(),
});
/** Read and the star, in Battuta and in the account (the person's click); archiving and the trash are `/api/mail/relocate`. */
const Patch = z.object({
  seen: z.boolean().optional(),
  flagged: z.boolean().optional(),
}).refine((b) => b.seen !== undefined || b.flagged !== undefined, { message: 'nothing to mark' });
const Mark = Patch.and(z.object({ id: z.string().min(8).max(100) }));
const ThreadMark = Patch;
/** A manual move: one or more thread roots, and one of the four labels the person can choose. */
const Move = z.object({
  ids: z.array(z.string().min(8).max(100)).min(1).max(100),
  label: z.enum(['important', 'normal', 'bulletin', 'spam']),
  /** «Los otros N son normales»: kept out of what the later learning uses as examples. */
  bulk: z.boolean().optional(),
});
const MoveAction = z.enum(['undo', 'hold', 'resume', 'keep']);
const BodyToken = z.object({ id: z.string().min(8).max(100), images: z.boolean() });
const MailServerBody = z.object({
  host: z.string().min(1).max(255), port: z.number().int().min(1).max(65_535),
  tls: z.enum(['implicit', 'starttls', 'plain']),
});
const MailAccountBody = z.object({
  name: z.string().min(1).max(100),
  address: z.string().min(3).max(320),
  user: z.string().min(1).max(320),
  provider: z.string().min(1).max(40),
  imap: MailServerBody.optional(), smtp: MailServerBody.optional(),
  // Read only to refuse them with `pop-unsupported`, never stripped into an IMAP account.
  receiver: z.enum(['imap', 'pop']).optional(), pop: z.unknown().optional(),
  hiddenFolders: z.array(z.string().min(1).max(255)).max(1_000).optional(),
  spamFolder: z.string().min(1).max(255).optional(),
  /** What its new mail announces: important only, all of it, or none. */
  notices: z.enum(['important', 'all', 'none']).optional(),
  keepImported: z.number().int().min(1).max(100_000).optional(),
  aliases: z.array(z.string().min(3).max(320)).max(100).optional(),
  authservId: z.string().max(255).optional(),
  oauth: z.object({
    clientId: z.string().min(1).max(200),
    tenant: z.string().max(200).optional(),
    secretExpiresAt: z.number().int().min(0).nullable().optional(),
  }).optional(),
});
/** The application's secret (a server's): it goes to the store, never to mail.json or back to the page. */
const ClientSecret = z.string().min(1).max(900).optional();
const AccountAdd = z.object({ account: MailAccountBody, password: z.string().min(1).max(1_000).optional(), clientSecret: ClientSecret });
const AccountEdit = z.object({ account: MailAccountBody.partial(), password: z.string().max(1_000).optional(), clientSecret: ClientSecret });
/** What an account announces: saved on its own, apart from its connection. */
const Notices = z.object({ notices: z.enum(['important', 'all', 'none']) });
/** A signature per address of the account, as HTML; the server cleans it and checks the address. */
const Signatures = z.object({ signatures: z.record(z.string().min(3).max(320), z.string().max(4_000)) });
/** «Pasar a IMAP»: the server, when the person changed the proposed one, and a password typed now. */
const ToImap = z.object({ imap: MailServerBody.optional(), password: z.string().max(1_000).optional() });
/** A check of a new account (with its password) or a saved one (the password typed, or the stored one). */
const AccountCheck = z.object({ account: MailAccountBody, password: z.string().max(1_000).optional(), id: z.string().min(1).max(100).optional() });
const SettingsPatch = z.object({
  criteria: z.string().max(4_000).optional(),
  classify: z.object({
    model: z.string().min(1).max(200).nullable().optional(),
    budget: z.object({
      maxTokens: z.number().int().min(1).max(2_000_000).optional(),
      maxUsd: z.number().positive().nullable().optional(),
    }).optional(),
    ask: z.enum(['little', 'normal', 'much']).optional(),
    reviewDays: z.number().int().min(1).max(90).optional(),
    previousUntil: z.number().int().min(0).optional(),
  }).optional(),
  rules: z.object({
    auto: z.boolean().optional(), spam: z.boolean().optional(), auth: z.boolean().optional(),
    blocked: z.boolean().optional(), self: z.boolean().optional(), serviceToModel: z.boolean().optional(), written: z.boolean().optional(),
    blockedSenders: z.array(z.object({ value: z.string().min(1).max(320), kind: z.enum(['address', 'domain']) })).max(1_000).optional(),
  }).optional(),
  corrections: z.array(z.object({ value: z.string().min(3).max(320), important: z.boolean() })).max(1_000).optional(),
  limits: z.object({
    accounts: z.number().int().min(1).max(10_000).optional(),
    folders: z.number().int().min(1).max(1_000).optional(),
    perFolder: z.number().int().min(1).max(5_000).optional(),
    bodyDays: z.number().int().min(1).max(365).optional(),
  }).optional(),
  reply: z.object({
    model: z.string().min(1).max(300).nullable().optional(),
    instructions: z.string().max(3_000).optional(),
    burstSeconds: z.number().int().min(1).max(600).optional(),
    perSenderPerHour: z.number().int().min(1).max(100).optional(),
    maxTokens: z.number().int().min(1_000).max(2_000_000).optional(),
    auto: z.boolean().optional(),
    saveSent: z.boolean().optional(),
  }).optional(),
});

export interface TokenDeps { secret: string; person: string; now?: () => number }

/**
 * A body token: 60 s, signed with a key of the process and tied to the person, the message and the
 * image policy. The iframe cannot send the page's session header, so this is its only credential.
 */
export class BodyTokens {
  private readonly d: TokenDeps;
  constructor(d: TokenDeps) { this.d = d; }

  issue(id: string, images: boolean): string {
    const exp = (this.d.now ?? Date.now)() + 60_000;
    const payload = Buffer.from(JSON.stringify({ p: this.d.person, id, i: images ? 1 : 0, e: exp, n: randomBytes(9).toString('base64url') })).toString('base64url');
    return `${payload}.${mac(this.d.secret, `mail-body:${payload}`)}`;
  }

  valid(token: string | null, id: string, images: boolean): boolean {
    if (!token) return false;
    const [payload, sig] = token.split('.');
    if (!payload || !sig || !safeEqual(sig, mac(this.d.secret, `mail-body:${payload}`))) return false;
    try {
      const v = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as { p?: unknown; id?: unknown; i?: unknown; e?: unknown };
      return v.p === this.d.person && v.id === id && v.i === (images ? 1 : 0) && typeof v.e === 'number' && v.e >= (this.d.now ?? Date.now)();
    } catch { return false; }
  }
}

/** The mail settings errors as HTTP: a missing account, a taken address, a locked store or bad input. */
function mailFailure(e: unknown): never {
  if (e instanceof MailAccountError) {
    // Another server or user than the saved ones: the page asks for the password again.
    if (e.message === 'bad-input: password-needed') throw new HttpError(400, 'password-needed');
    // Mail is read by IMAP only: an account asked for by POP is refused with its own code.
    if (e.message === 'bad-input: pop-unsupported') throw new HttpError(400, 'pop-unsupported');
    const status = e.code === 'not-found' ? 404 : e.code === 'exists' ? 409 : e.code === 'secrets' ? 423 : e.code === 'busy' ? 429 : 400;
    throw new HttpError(status, e.code);
  }
  if (e instanceof MailSettingsError) throw new HttpError(409, e.code);
  throw e;
}

/** The unified inbox, its local marks and the short-lived authenticated body route. */
export function mailRoutes(mail: MailService, tokens: TokenDeps): Route[] {
  const bodyTokens = new BodyTokens(tokens);
  return [
    ...mailWriteRoutes(mail),
    ...mailRelocateRoutes(mail),
    ...mailTagRoutes(mail),
    ...mailFilterRoutes(mail),
    ...mailRoutineSendRoutes(mail),
    {
      // A file of a message, sent as it arrives: the service writes it to disk and refuses it the
      // moment it passes the account's cap. A cut upload leaves nothing behind.
      method: 'POST', path: '/api/mail/attachments', access: 'session',
      handler: async ({ res, url, req }) => {
        const account = z.string().min(1).max(100).parse(url.searchParams.get('account') ?? '');
        const name = z.string().min(1).max(255).parse(url.searchParams.get('name') ?? '');
        const ct = (req.headers['content-type'] ?? '').split(';')[0]!.trim();
        if (ct !== 'application/octet-stream') throw new HttpError(415, 'octet-stream-only');
        try {
          sendJson(res, 201, await mail.uploadAttachment(account, name, req as AsyncIterable<Buffer>));
        } catch (e) { throw attachmentTold(e); }
      },
    },
    {
      // A file of a received message, for the page to save or show from a blob: it is always sent
      // as bytes to download, so the browser never runs it as a page of this origin.
      method: 'GET', path: '/api/mail/messages/:id/attachments/:index', access: 'session',
      handler: async ({ res, params }) => {
        if (!/^\d{1,3}$/.test(params.index ?? '')) throw new HttpError(400, 'bad-index');
        let file;
        try { file = await mail.receivedAttachment(params.id!, Number(params.index)); } catch (e) { throw attachmentTold(e); }
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-length': file.content.byteLength,
          'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
          'content-security-policy': 'sandbox',
        });
        res.end(file.content);
      },
    },
    {
      method: 'GET', path: '/api/mail/inbox', access: 'session',
      handler: async ({ res, url }) => {
        const filter = Filter.catch('important').parse(url.searchParams.get('filter') ?? 'important') as MailInboxFilter;
        const account = url.searchParams.get('account') ?? undefined;
        const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit') ?? 60) || 60));
        const offset = Math.max(0, Number(url.searchParams.get('offset') ?? 0) || 0);
        const folder = url.searchParams.get('folder') ?? undefined;
        const tag = url.searchParams.get('tag')?.slice(0, 100) || undefined;
        // A folder is one of an account this Battuta has, and one it can open: anything else is 404,
        // never a listing of a name someone made up.
        if (filter === 'folder') {
          if (!account || !folder) throw new HttpError(400, 'folder');
          if (!(await mail.folderExists(account, folder))) throw new HttpError(404, 'not-found');
        }
        if (filter === 'tag' && !tag) throw new HttpError(400, 'tag');
        sendJson(res, 200, await mail.mailInbox(filter, account, limit, offset, filter === 'folder' ? folder : undefined, filter === 'tag' ? tag : undefined));
      },
    },
    {
      method: 'GET', path: '/api/mail/search', access: 'session',
      handler: async ({ res, url }) => {
        const scope = SearchScope.parse(Object.fromEntries(url.searchParams));
        const q = (url.searchParams.get('q') ?? '').slice(0, 200);
        sendJson(res, 200, await mail.mailSearch(q, scope.filter, scope.account, scope.folder));
      },
    },
    {
      method: 'GET', path: '/api/mail/search-account', access: 'session',
      handler: async ({ res, url }) => {
        const scope = SearchScope.parse(Object.fromEntries(url.searchParams));
        const q = (url.searchParams.get('q') ?? '').slice(0, 200);
        const stop = new AbortController();
        const close = (): void => stop.abort();
        res.on('close', close);
        try {
          sendJson(res, 200, await mail.mailSearchAccount(q, scope.filter, scope.account, scope.folder, stop.signal));
        } catch (e) {
          throw searchTold(e);
        } finally {
          res.off('close', close);
        }
      },
    },
    {
      method: 'GET', path: '/api/mail/folder/more', access: 'session',
      handler: async ({ res, url }) => {
        const account = url.searchParams.get('account') ?? '';
        const folder = url.searchParams.get('folder') ?? '';
        if (!account || !folder) throw new HttpError(400, 'folder');
        const stop = new AbortController();
        const close = (): void => stop.abort();
        res.on('close', close);
        try {
          sendJson(res, 200, await mail.mailFolderOlder(account, folder, stop.signal));
        } catch (e) {
          throw searchTold(e);
        } finally {
          res.off('close', close);
        }
      },
    },
    {
      method: 'GET', path: '/api/mail/thread/:id', access: 'session',
      handler: async ({ res, params }) => {
        const view = await mail.mailThread(params.id!);
        if (!view) throw new HttpError(404, 'not-found');
        sendJson(res, 200, view);
      },
    },
    {
      method: 'POST', path: '/api/mail/thread/:id/summary', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(Empty);
        try { sendJson(res, 200, { summary: await mail.summarizeThread(params.id!) }); } catch (e) { throw summaryTold(e); }
      },
    },
    {
      method: 'POST', path: '/api/mail/thread/:id/mark', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(ThreadMark);
        const found = await mail.markThread(params.id!, changeOf(b)).catch(refused);
        if (!found) throw new HttpError(404, 'not-found');
        sendJson(res, 200, { ok: true });
      },
    },
    {
      method: 'POST', path: '/api/mail/classify-previous', access: 'session',
      handler: async ({ res }) => { sendJson(res, 200, await mail.classifyPrevious()); },
    },
    {
      method: 'POST', path: '/api/mail/review/retry', access: 'session',
      handler: async ({ res }) => { sendJson(res, 200, await mail.retryReview()); },
    },
    {
      method: 'POST', path: '/api/mail/move', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(Move);
        try {
          sendJson(res, 200, await mail.moveThreads(b.ids, b.label, b.bulk === true));
        } catch (e) {
          if (e instanceof MailMoveError && e.code === 'not-found') throw new HttpError(404, 'not-found');
          throw e;
        }
      },
    },
    {
      method: 'POST', path: '/api/mail/move/:id/:action', access: 'session',
      handler: async ({ res, params }) => {
        const action = MoveAction.parse(params.action);
        const id = params.id!;
        const done = action === 'undo' ? await mail.undoMove(id)
          : action === 'hold' ? await mail.holdMove(id)
            : action === 'resume' ? await mail.resumeMove(id)
              : await mail.keepMove(id);
        if (!done) throw new HttpError(404, 'not-found');
        sendJson(res, 200, { ok: true });
      },
    },
    {
      method: 'POST', path: '/api/mail/mark', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(Mark);
        const found = await mail.markMail(b.id, changeOf(b)).catch(refused);
        if (!found) throw new HttpError(404, 'not-found');
        sendJson(res, 200, { ok: true });
      },
    },
    {
      method: 'POST', path: '/api/mail/body-token', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(BodyToken);
        if (!(await mail.mailBody(b.id))) throw new HttpError(404, 'not-found');
        const token = bodyTokens.issue(b.id, b.images);
        sendJson(res, 200, { url: `/api/mail/body/${encodeURIComponent(b.id)}?images=${b.images ? 1 : 0}&token=${encodeURIComponent(token)}` });
      },
    },
    {
      method: 'GET', path: '/api/mail/settings', access: 'session',
      handler: async ({ res }) => sendJson(res, 200, await mail.mailSettings()),
    },
    {
      method: 'POST', path: '/api/mail/accounts', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(AccountAdd);
        try { await mail.addAccount(b.account, b.password, b.clientSecret); } catch (e) { mailFailure(e); }
        sendJson(res, 200, await mail.mailSettings());
      },
    },
    {
      method: 'POST', path: '/api/mail/accounts/check', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(AccountCheck);
        let view;
        try { view = await mail.checkAccount(b.account, b.password || undefined, b.id); } catch (e) { mailFailure(e); }
        sendJson(res, 200, view);
      },
    },
    {
      method: 'GET', path: '/api/mail/provider', access: 'session',
      handler: async ({ res, url }) => {
        const address = (url.searchParams.get('address') ?? '').slice(0, 320);
        let found;
        try { found = await mail.providerOf(address); } catch (e) { mailFailure(e); }
        sendJson(res, 200, { found });
      },
    },
    {
      // «Entrar con la cuenta»: the address of Microsoft's page, for this page session; the one
      // account callback of Battuta finishes it.
      method: 'POST', path: '/api/mail/accounts/:id/sign-in', access: 'session',
      handler: async ({ res, params, body, sid }) => {
        await body(Empty);
        let r: { url: string } | undefined;
        try { r = await mail.signIn(params.id!, sid ?? ''); } catch (e) { mailFailure(e); }
        sendJson(res, 200, { url: r!.url });
      },
    },
    {
      method: 'POST', path: '/api/mail/accounts/:id/sign-out', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(Empty);
        try { await mail.signOut(params.id!); } catch (e) { mailFailure(e); }
        sendJson(res, 200, await mail.mailSettings());
      },
    },
    {
      method: 'GET', path: '/api/mail/accounts/:id/admin-consent', access: 'session',
      handler: async ({ res, params }) => {
        let url = '';
        try { url = mail.adminConsentUrl(params.id!); } catch (e) { mailFailure(e); }
        sendJson(res, 200, { url });
      },
    },
    {
      method: 'POST', path: '/api/mail/accounts/:id/retry', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(Empty);
        try { await mail.retryAccount(params.id!); } catch (e) { mailFailure(e); }
        sendJson(res, 200, { ok: true });
      },
    },
    {
      // «Comprobar»: one immediate read of the account, without waiting for IDLE or its poll.
      method: 'POST', path: '/api/mail/accounts/:id/check-now', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(Empty);
        try { sendJson(res, 200, await mail.checkNowAccount(params.id!)); } catch (e) { mailFailure(e); }
      },
    },
    {
      method: 'POST', path: '/api/mail/check-now', access: 'session',
      handler: async ({ res, body }) => {
        await body(Empty);
        try { sendJson(res, 200, { checks: await mail.checkAllNow() }); } catch (e) { mailFailure(e); }
      },
    },
    {
      // «Gente a la que he escrito»: addresses only, for the screen and the free rule.
      method: 'GET', path: '/api/mail/accounts/:id/written', access: 'session',
      handler: async ({ res, params }) => {
        try { sendJson(res, 200, { account: params.id!, addresses: await mail.writtenAddresses(params.id!) }); } catch (e) { mailFailure(e); }
      },
    },
    {
      method: 'POST', path: '/api/mail/accounts/:id/edit', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(AccountEdit);
        try { await mail.editAccount(params.id!, b.account, b.password || undefined, b.clientSecret); } catch (e) { mailFailure(e); }
        sendJson(res, 200, await mail.mailSettings());
      },
    },
    {
      // What one account announces: its own light save, so its watcher and its old-mail import go on.
      method: 'POST', path: '/api/mail/accounts/:id/notices', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(Notices);
        try { await mail.setAccountNotices(params.id!, b.notices); } catch (e) { mailFailure(e); }
        sendJson(res, 200, await mail.mailSettings());
      },
    },
    {
      // The signature of each address of the account: its own light save, as its notices are.
      method: 'POST', path: '/api/mail/accounts/:id/signatures', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(Signatures);
        try { await mail.setAccountSignatures(params.id!, b.signatures); } catch (e) { mailFailure(e); }
        sendJson(res, 200, await mail.mailSettings());
      },
    },
    {
      // «Pasar a IMAP»: the server Battuta proposes for an account an earlier version read by POP.
      method: 'GET', path: '/api/mail/accounts/:id/imap', access: 'session',
      handler: async ({ res, params }) => {
        try { sendJson(res, 200, { imap: await mail.imapProposal(params.id!) }); } catch (e) { mailFailure(e); }
      },
    },
    {
      // It signs in first: if it does not get in, the account stays as it was and the reason comes back.
      method: 'POST', path: '/api/mail/accounts/:id/imap', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(ToImap);
        let result;
        try { result = await mail.passToImap(params.id!, { ...(b.imap ? { imap: b.imap } : {}), ...(b.password ? { password: b.password } : {}) }); } catch (e) { mailFailure(e); }
        sendJson(res, 200, { result, settings: await mail.mailSettings() });
      },
    },
    {
      method: 'POST', path: '/api/mail/accounts/:id/remove', access: 'session',
      handler: async ({ res, params }) => {
        try { await mail.removeAccount(params.id!); } catch (e) { mailFailure(e); }
        sendJson(res, 200, await mail.mailSettings());
      },
    },
    {
      method: 'POST', path: '/api/mail/settings', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(SettingsPatch);
        try { await mail.saveMailSettings(b); } catch (e) { mailFailure(e); }
        sendJson(res, 200, await mail.mailSettings());
      },
    },
    {
      method: 'GET', path: '/api/mail/body/:id', access: 'public',
      handler: async ({ res, params, url }) => {
        const id = params.id!;
        const images = url.searchParams.get('images') === '1';
        if (!bodyTokens.valid(url.searchParams.get('token'), id, images)) throw new HttpError(403, 'bad-token');
        const body = await mail.mailBody(id);
        if (!body) throw new HttpError(404, 'not-found');
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'x-frame-options': 'SAMEORIGIN',
          'cross-origin-resource-policy': 'same-origin',
          'content-security-policy': MAIL_BODY_POLICY(images),
        });
        res.end(bodyDoc(body.html, body.text, images));
      },
    },
  ];
}

/** Only the marks the body named. */
function changeOf(b: z.infer<typeof Patch>): { seen?: boolean; flagged?: boolean } {
  return {
    ...(b.seen !== undefined ? { seen: b.seen } : {}),
    ...(b.flagged !== undefined ? { flagged: b.flagged } : {}),
  };
}

/** A mark the mailbox's permissions refuse is 403; the module off is 409. */
function refused(e: unknown): never {
  if (e instanceof MailActionError && e.code === 'denied') throw new HttpError(403, 'denied');
  if (e instanceof MailActionError && e.code === 'disabled') throw new HttpError(409, 'disabled');
  throw e;
}

/** «Buscar en la cuenta» y «Cargar más»: a foreign or unknown account is 404, a refused search 422. */
function searchTold(e: unknown): unknown {
  if (!(e instanceof MailSearchError)) return e;
  if (e.code === 'not-found') return new HttpError(404, 'not-found');
  if (e.code === 'unsupported-charset') return new HttpError(422, 'unsupported-charset');
  return new HttpError(409, e.code);
}

/** «Resumir el hilo»: gone or too short is 4xx, no model 409, the day's cap or a click too soon 429. */
function summaryTold(e: unknown): Error {
  if (!(e instanceof MailSummaryError)) return e instanceof Error ? e : new Error(String(e));
  const status = e.code === 'not-found' ? 404
    : e.code === 'too-short' || e.code === 'no-model' || e.code === 'no-account' ? 409
      : e.code === 'budget' || e.code === 'busy' ? 429
        : e.code === 'no-store' ? 503 : 400;
  return new HttpError(status, e.code);
}

/** An attachment the service refused: its code, and the cap and the excess when it was the size. */
function attachmentTold(e: unknown): never {
  if (!(e instanceof MailAttachmentError)) throw e;
  const status = e.code === 'too-big' ? 413
    : e.code === 'not-found' ? 404
      : e.code === 'denied' ? 403
        : e.code === 'no-store' ? 503
          : e.code === 'off' ? 409 : 400;
  throw new HttpError(status, e.code, {
    ...(e.limit !== undefined ? { limit: e.limit } : {}),
    ...(e.over !== undefined ? { over: e.over } : {}),
  });
}
