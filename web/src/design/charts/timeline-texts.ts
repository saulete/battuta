/** The words of a timeline, in the page's language: the chart has no texts of its own. */
export interface TimelineTexts {
  zoomIn: string;
  zoomOut: string;
  /** Back to the whole time. */
  all: string;
  /** «discutido»: in the tip and the list. */
  disputed: string;
  /** «+3 hechos», said for a group. */
  more: (n: number) => string;
  /** The zone the page gave is not one `Intl` knows: the hours are in UTC. */
  badZone: (zone: string) => string;
  /** How to walk it, said after its name («Flechas: de un hecho a otro…»). */
  keys: string;
  /** With no facts. */
  empty: string;
  /** «sin revisar»: a fact a session added that no person has looked at, in the tip, the detail and the list. */
  unreviewed?: string;
  /** The words of its navigation: with them it offers levels, periods, «Ir a», filters and the detail. */
  nav?: TimelineNavTexts;
}

/** The navigation's words: levels, the period before and after, «Ir a», the filters and the detail. */
export interface TimelineNavTexts {
  /** The name of the levels («Escala») and each one («Años», «Meses», «Días»). */
  level: string;
  years: string;
  months: string;
  days: string;
  /** The period before and after the one in sight («Periodo anterior»). */
  previous: string;
  next: string;
  /** The date field: its name («Ir a la fecha»), its example («AAAA, AAAA-MM o AAAA-MM-DD»), its button and what it says to what it cannot read. */
  goTo: string;
  goToHint: string;
  goToButton: string;
  goToBad: string;
  /** The filter by entity, and its choice of all («Entidad», «Todas»). */
  entity: string;
  allEntities: string;
  /** The filter by lane, the type of fact, and its choice of all («Tipo», «Todos»). */
  lane: string;
  allLanes: string;
  /** The detail of a fact: its name, its close button, and the names of its parts. */
  detail: string;
  close: string;
  entities: string;
  source: string;
  /** Said after a link's name to a screen reader: it opens in another tab. */
  newTab: string;
  /** «3 hechos este día»: a mark that stands for the facts of one day. */
  sameDay: (n: number) => string;
}
