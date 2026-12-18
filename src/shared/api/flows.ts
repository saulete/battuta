/**
 * The cards a flow leaves in «Te toca» (spec 6, «El estado guardado de un flujo»), as the page reads
 * them: the fields of the invoice with the words of the document they come from, the outputs the
 * person can choose and the decision in force. Everything here is data: the page paints it as text.
 */

/** One field of the card and, when it came from a `leer` step, the exact words it was copied from. */
export interface FlowFieldView {
  nombre: string;
  valor: unknown;
  cita?: string;
}

/** One output the person can choose («Pedir corrección», «Aceptar la diferencia»…). */
export interface FlowOutputView {
  id: string;
  texto: string;
  /** This output lets the person change a text before it goes on (the answer's `texto`), shown filled in with `valor`. */
  edita?: { valor: unknown };
  /** The connector tools that run if the person chooses it («odoo: create»): said under the buttons. */
  tools?: string[];
}

/** A decision taken on a card; a later one names the one it corrects. */
export interface FlowDecisionView {
  id: string;
  seq: number;
  salida: string;
  comment: string | null;
  by: string;
  byName: string;
  at: number;
  /** The decision this one corrects; null for the first. */
  replaces: string | null;
  /** The text the person changed, for an output that lets them (`edita`). */
  texto?: string | null;
}

/** A card waiting for the person, or one already decided when the record asks for it. */
export interface FlowCardView {
  id: string;
  routine: string;
  run: string;
  caseKey: string;
  /** The case's file name as it came: data, never a path. */
  name: string;
  step: string;
  /** `unreviewed`: a case that failed three runs, or one whose step may have changed a connector, goes to the person with why. */
  kind: 'approval' | 'unreviewed';
  status: 'waiting' | 'decided' | 'closed';
  fields: FlowFieldView[];
  salidas: FlowOutputView[];
  failure: { step: string; error: string; code?: string } | null;
  /** The decision in force. */
  decision: FlowDecisionView | null;
  /** Why a card closed without a decision (`routine-deleted`). */
  closedReason: string | null;
  createdAt: number;
  /** The singular and plural the flow uses for a case («factura», «facturas»); null if its version is gone. */
  noun: { one: string; many: string } | null;
  /** The routine's name and project, added by the route from the routine list; null if it is gone. */
  routineName?: string | null;
  projectPath?: string | null;
}

/** The waiting cards of every routine, oldest first, and how many wait in all. */
export interface FlowCardsView {
  cards: FlowCardView[];
  total: number;
}
