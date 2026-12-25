import { NEEDS_CONFIRMATION, readWebPage, type FlowTools, type ToolInfo } from '../core/flows/index.ts';
import type { Connectors } from '../core/connectors.ts';
import { insideExternal } from '../shared/external.ts';
import { safeNet, type SafeNet } from '../system/safe-net/index.ts';
import { MAIL_ACTION_FLOW_TOOL, MAIL_DRAFT_FLOW_TOOL, MAIL_SEND_FLOW_TOOL, draftOrderOf, flowActionRequestOf, mailActionRefusal, mailDraftRefusal, mailSendAnswer, mailSendRefusal, MailAgentDraftError } from '../core/mail/index.ts';
import type { MailFlowActionRequest, MailRoutineSendOutcome, MailDraftOrder } from '../core/mail/index.ts';

/**
 * The tools of a flow on this server (core/flows/connector-step.ts): the person's connectors on in
 * the flow's project, run by Battuta under the person's permissions, and the web pages an AI step
 * reads through the same checked network as a remote connector, never this computer's own network.
 * And Battuta's own mail tools: `battuta__dejar_borrador` (a draft in the person's account, by the
 * same function as the sessions' `mail_draft`), `battuta__accion_correo` and `battuta__enviar_correo`
 * (core/mail/tools.ts).
 */

type Fetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

export interface FlowToolsDeps {
  connectors: () => Connectors | null;
  /** The flow's project: its connectors, and its own definitions in `.battuta-project/connectors.json` (read in `cwd`, a worktree's, or the project). */
  project: string;
  cwd?: string;
  /** Who asks, in the connectors' audit and errors: a routine's run or a session's trial. */
  caller: string;
  /** A page's: a tool that turns out not to only read at the call itself is never run. */
  onlyReads?: boolean;
  /** Tests: their own web (a local fake). */
  fetch?: Fetch;
  /**
   * Battuta's own `battuta__dejar_borrador`: `leave` leaves a draft as this routine's flow, never
   * sends (`confirmed`: the person's click on the case came before the step); `decision` is the
   * mailbox's answer for it now, as a connector tool's. `describe-only`: a trial or a card, which say
   * what the tool is and never leave a draft. Absent: the tool is not here.
   */
  mailDraft?: { leave: (order: MailDraftOrder, confirmed: boolean) => Promise<unknown>; decision: () => 'yes' | 'ask' | 'no' } | 'describe-only';
  /**
   * Battuta's own `battuta__accion_correo`: labels, moves, archives, stars, reads or trashes up to
   * 50 messages as this routine's flow, never sends. `decision` is the mailbox's answer for it.
   */
  mailAction?: { apply: (request: MailFlowActionRequest, confirmed: boolean) => Promise<unknown>; decision: () => 'yes' | 'ask' | 'no' } | 'describe-only';
  /**
   * Battuta's own `battuta__enviar_correo`: sends as this routine only with the person's permission
   * for it (core/mail/routine-send/), else leaves a draft and a row in «Te toca». `decision` is the
   * draft's: without the permission a send is a draft, never a refusal.
   */
  mailSend?: { send: (order: MailDraftOrder, confirmed: boolean) => Promise<MailRoutineSendOutcome>; decision: () => 'yes' | 'ask' | 'no' } | 'describe-only';
}

const [OWN, DRAFT] = MAIL_DRAFT_FLOW_TOOL.tool.split('__') as [string, string];
const [, ACTION] = MAIL_ACTION_FLOW_TOOL.tool.split('__') as [string, string];
const [, SEND] = MAIL_SEND_FLOW_TOOL.tool.split('__') as [string, string];

/** One checked network for every flow's web reads: names that resolve to a private or local address, or to this computer by any of its addresses, are refused. */
let shared: SafeNet | null = null;
const webFetch = (): Fetch => (shared ??= safeNet({ allowPrivate: false, allowLocal: false, neverThisComputer: true })).fetch;

export function flowTools(d: FlowToolsDeps): FlowTools {
  const where = { project: d.project, cwd: d.cwd ?? d.project };
  return {
    describe: async (connector, tool): Promise<ToolInfo | null> => {
      if (connector === OWN && tool === DRAFT && d.mailDraft) {
        const decision = d.mailDraft === 'describe-only' ? 'yes' : d.mailDraft.decision();
        return { readOnly: false, decision, description: MAIL_DRAFT_FLOW_TOOL.description, schema: MAIL_DRAFT_FLOW_TOOL.schema };
      }
      if (connector === OWN && tool === ACTION && d.mailAction) {
        const decision = d.mailAction === 'describe-only' ? 'yes' : d.mailAction.decision();
        return { readOnly: false, decision, description: MAIL_ACTION_FLOW_TOOL.description, schema: MAIL_ACTION_FLOW_TOOL.schema };
      }
      if (connector === OWN && tool === SEND && d.mailSend) {
        const decision = d.mailSend === 'describe-only' ? 'yes' : d.mailSend.decision();
        return { readOnly: false, decision, description: MAIL_SEND_FLOW_TOOL.description, schema: MAIL_SEND_FLOW_TOOL.schema };
      }
      const c = d.connectors();
      if (!c) return null;
      // The search ranks by the tool's words: the exact one is among its first answers.
      const found = (await c.find({ ...where, query: tool.replace(/[_.-]+/g, ' ') })).find((f) => f.connector === connector && f.tool === tool);
      if (found) return { readOnly: found.readOnly, decision: found.decision, description: found.description, schema: found.schema };
      const t = (await c.view(where)).connectors.find((x) => x.name === connector && x.onInProject !== false)?.tools.find((x) => x.name === tool);
      return t && t.decision !== 'no' ? { readOnly: t.readOnly, decision: t.decision, description: t.description, schema: t.parameters.slice(0, 4000) } : null;
    },
    call: async ({ connector, tool, input, confirmed, signal }) => {
      if (connector === OWN && tool === DRAFT && d.mailDraft) {
        if (d.mailDraft === 'describe-only') return { ok: false, error: 'trial: no draft is left in a trial' };
        try {
          await d.mailDraft.leave(draftOrderOf(input), confirmed);
          return { ok: true, text: JSON.stringify({ borrador: 'en Borradores' }) };
        } catch (e) {
          const refused = mailDraftRefusal(e);
          return { ok: false, error: e instanceof MailAgentDraftError && e.code === 'ask' ? `${NEEDS_CONFIRMATION}: ${refused}` : `mail: ${refused}` };
        }
      }
      if (connector === OWN && tool === ACTION && d.mailAction) {
        if (d.mailAction === 'describe-only') return { ok: false, error: 'trial: nothing is changed in a trial' };
        try {
          const request = flowActionRequestOf(input);
          await d.mailAction.apply(request, confirmed);
          return { ok: true, text: JSON.stringify({ accion: request.action, hecho: 'sí' }) };
        } catch (e) {
          const refused = mailActionRefusal(e);
          return { ok: false, error: (e as { code?: unknown })?.code === 'ask' ? `${NEEDS_CONFIRMATION}: ${refused}` : `mail: ${refused}` };
        }
      }
      if (connector === OWN && tool === SEND && d.mailSend) {
        if (d.mailSend === 'describe-only') return { ok: false, error: 'trial: nothing is sent or left in a trial' };
        try {
          return { ok: true, text: mailSendAnswer(await d.mailSend.send(draftOrderOf(input), confirmed)) };
        } catch (e) {
          const refused = mailSendRefusal(e);
          return { ok: false, error: e instanceof MailAgentDraftError && e.code === 'ask' ? `${NEEDS_CONFIRMATION}: ${refused}` : `mail: ${refused}` };
        }
      }
      const c = d.connectors();
      if (!c) return { ok: false, error: 'no-connectors: connectors are not available here' };
      let asked = false;
      // The person's click on the case's card is the yes a tool they ask about needs; no card of its own.
      const r = await c.run({
        sessionId: d.caller, ...where, name: connector, tool, input, ...(signal ? { signal } : {}), ...(d.onlyReads ? { onlyReads: true } : {}),
        ask: async () => { asked = true; return confirmed ? 'allow' : 'deny'; },
      });
      if (typeof r === 'string') return { ok: true, text: insideExternal(r) };
      if (asked && !confirmed) return { ok: false, error: `${NEEDS_CONFIRMATION}: ${connector}__${tool} asks the person before it runs: put a visto_bueno before this step, or allow it in Ajustes › Permisos` };
      return { ok: false, error: `connector: ${insideExternal(r.text)}` };
    },
    readWeb: (url, signal) => readWebPage(d.fetch ?? webFetch(), url, signal ? { signal } : {}),
  };
}
