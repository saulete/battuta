import type { Key } from './i18n/t.ts';

/**
 * «Prueba esto»: six things to try on the demo project, each one ending in a deliverable.
 * Four open a Kit recipe's form with the demo's file already in it; two put a message in the project's
 * new-session box. Nothing is sent until the person confirms. Their texts live in the language
 * chunks (`src/shared/i18n/messages/{es,en}/`, `projects.demo.tries.<id>`), in the demo's language,
 * not the page's: the file names are the demo's.
 */

/** What a file is in the demo, whatever its name: an older demo has the English names. */
export type DemoRole = 'meetingNotes' | 'customerRequest' | 'deadlines' | 'contractV1' | 'contractV2' | 'sales' | 'invoices';

/**
 * The names each role may have, in the order they are looked for: this language's first, then the
 * other's (an older demo, or one made in the other language). A role may be a folder (`folder`).
 */
export const DEMO_ROLES: Record<DemoRole, { names: string[]; folder?: true }> = {
  meetingNotes: { names: ['notas-reunion.docx', 'meeting-notes.docx'] },
  customerRequest: { names: ['bandeja/solicitud-cliente.docx', 'inbox/customer-request.docx'] },
  deadlines: { names: ['vencimientos.xlsx', 'deadlines.xlsx'] },
  contractV1: { names: ['contrato-v1.docx', 'contract-v1.docx'] },
  contractV2: { names: ['contrato-v2.docx', 'contract-v2.docx'] },
  sales: { names: ['ventas.xlsx', 'sales.xlsx'] },
  invoices: { names: ['facturas', 'invoices'], folder: true },
};

export type DemoTryId = 'minutes' | 'reply' | 'due' | 'contract' | 'sales' | 'invoices';

/**
 * One try. `recipe`: the Kit recipe it opens, with the first role's file as an attachment or, with
 * `field`, as that field's value; `texts`: fields filled with a text of the language files;
 * `values`: fields filled with a value as it is (a list's value is not translated); `indications`:
 * «Indicaciones para esta vez», for what the recipe would not do alone (a document for Entregables).
 * Without a recipe it is a message (`projects.demo.tries.<id>.prompt`, with `{file1}`, `{file2}`…).
 */
export interface DemoTry {
  id: DemoTryId;
  roles: DemoRole[];
  recipe?: { name: string; field?: string; texts?: Record<string, Key>; values?: Record<string, string>; indications?: Key };
}

export const DEMO_TRIES: readonly DemoTry[] = [
  { id: 'minutes', roles: ['meetingNotes'], recipe: { name: 'kit-meeting-minutes' } },
  { id: 'reply', roles: ['customerRequest'], recipe: { name: 'kit-reply-email', texts: { email: 'projects.demo.tries.reply.values.email', answer: 'projects.demo.tries.reply.values.answer' }, values: { tone: 'formal' }, indications: 'projects.demo.tries.reply.indications' } },
  { id: 'due', roles: ['deadlines'], recipe: { name: 'kit-due-dates', field: 'sheet' } },
  { id: 'contract', roles: ['contractV1', 'contractV2'] },
  { id: 'sales', roles: ['sales'], recipe: { name: 'kit-summarize-document', texts: { focus: 'projects.demo.tries.sales.values.focus' }, values: { length: 'one-page' } } },
  // The invoices are PDFs: read_document reads them. The message names the tool, which
  // lists the folder too: without it a free model went to the terminal to list it.
  { id: 'invoices', roles: ['invoices'] },
];

/** A try whose files are all in the demo, with them in the order of its roles. */
export interface DemoTryFound { id: DemoTryId; files: string[] }
