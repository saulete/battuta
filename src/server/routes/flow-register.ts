import { csvText } from '../../shared/csv.ts';
import type { IncomingMessage } from 'node:http';
import type { Lang, T } from '../../shared/i18n/t.ts';
import { makeT } from '../../shared/i18n/t.ts';
import { HttpError, sendJson, type Route } from '../http.ts';
import { FlowStoreError, FlowRegister, runDate, type FlowRegisterDecisionRow } from '../../core/flows/index.ts';

/**
 * The register of a routine's runs, for its Ejecuciones tab (spec 6, «El estado guardado de un
 * flujo»): a page of runs with their live counts, one run with its cases, steps and decisions, and
 * every decision of the routine as a CSV («Descargar la hoja»). Read only.
 *
 * Each row is the person's (the store's owner), and the request must come from that person: another
 * one finds no run and downloads nothing. Without a data store there is no register (503).
 */
export interface FlowRegisterRouteDeps {
  register: FlowRegister | null;
  /** The request comes from the person whose runs these are (as the cards' routes). */
  owns: (req: IncomingMessage) => Promise<boolean>;
  /** The page's language, for the CSV's words. */
  lang: (req: IncomingMessage) => Lang;
}

/**
 * A CSV of the decisions, in the page's language: UTF-8 with a BOM and the delimiter that
 * spreadsheet does not take for a decimal comma (`;` in Spanish, `,` in English). Dates are local,
 * `YYYY-MM-DD HH:MM`, which spreadsheets read as a date.
 */
export function decisionsCsv(rows: readonly FlowRegisterDecisionRow[], t: T, lang: Lang): string {
  const sep = lang === 'es' ? ';' : ',';
  const when = (at: number): string => {
    const d = new Date(at);
    const two = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
  };
  const header = [
    t('flows.register.csv.run'), t('flows.register.csv.case'), t('flows.register.csv.why'),
    t('flows.register.csv.decision'), t('flows.register.csv.comment'), t('flows.register.csv.who'),
    t('flows.register.csv.when'), t('flows.register.csv.corrects'),
  ];
  const lines = [header, ...rows.map((r) => [
    r.runDate,
    r.caseName,
    r.why,
    r.decision,
    r.comment,
    r.by,
    when(r.at),
    r.corrects ? t('flows.register.csv.correctsValue', { decision: r.corrects.decision, by: r.corrects.by, when: when(r.corrects.at) }) : '',
  ])];
  return csvText(lines, sep);
}

/** The CSV's case column with the flow's own word («factura»), title-cased. */
function withCaseWord(t: T, noun: string): T {
  return (key, vars) => (key === 'flows.register.csv.case'
    ? `${noun.charAt(0).toUpperCase()}${noun.slice(1)}`
    : t(key, vars));
}

export function flowRegisterRoutes(d: FlowRegisterRouteDeps): Route[] {
  const mine = async (req: IncomingMessage): Promise<FlowRegister> => {
    if (!(await d.owns(req))) throw new HttpError(404, 'not-found');
    if (!d.register) throw new HttpError(503, 'no-store');
    return d.register;
  };
  return [
    {
      method: 'GET', path: '/api/flows/routines/:routine/runs', access: 'session',
      handler: async ({ req, res, url, params }) => {
        if (!(await d.owns(req))) { sendJson(res, 200, { runs: [], total: 0 }); return; }
        if (!d.register) throw new HttpError(503, 'no-store');
        const asked = Number(url.searchParams.get('limit') ?? 20);
        const limit = Number.isFinite(asked) ? asked : 20;
        try { sendJson(res, 200, await d.register.runs(params.routine!, limit)); } catch (e) { throw told(e); }
      },
    },
    {
      method: 'GET', path: '/api/flows/routines/:routine/runs/:run', access: 'session',
      handler: async ({ req, res, params }) => {
        const register = await mine(req);
        try {
          const run = await register.run(params.routine!, params.run!);
          if (!run) throw new HttpError(404, 'not-found');
          sendJson(res, 200, run);
        } catch (e) { throw told(e); }
      },
    },
    {
      method: 'GET', path: '/api/flows/routines/:routine/decisions.csv', access: 'session',
      handler: async ({ req, res, params }) => {
        const register = await mine(req);
        const lang = d.lang(req);
        const t = makeT(lang);
        try {
          const page = await register.runs(params.routine!, 1);
          const noun = page.runs[0]?.caseName?.uno;
          const rows = await register.decisions(params.routine!);
          const body = decisionsCsv(rows, noun ? withCaseWord(t, noun) : t, lang);
          const name = t('flows.register.csv.file', { date: runDate(Date.now()) });
          res.writeHead(200, {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
            'x-content-type-options': 'nosniff',
            'cache-control': 'no-store',
          });
          res.end(body);
        } catch (e) { throw told(e); }
      },
    },
  ];
}

function told(e: unknown): unknown {
  return e instanceof FlowStoreError ? new HttpError(e.code === 'not-found' ? 404 : 503, e.code) : e;
}
