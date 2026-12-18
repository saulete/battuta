import type { MailTagColor } from '../../../shared/mail.ts';

/** A tag as the store keeps it; the view leaves out what the account keeps in private. */
export interface MailTagRecord {
  /** The account row, or '' for the person's definition of a common tag. */
  account: string;
  id: string;
  name: string;
  color: MailTagColor;
  keyword: string;
  remote: string;
  createdAt: number;
}

/** One common tag: the rows that share its exact name across the person's accounts. */
export interface CommonTag {
  /** Stable common id: the definition row when there is one, else the oldest account row. */
  id: string;
  name: string;
  /** The colour of the oldest row, the one the others are equalised to. */
  color: MailTagColor;
  createdAt: number;
  definition: MailTagRecord | null;
  /** Every row of the common tag, oldest first. */
  rows: MailTagRecord[];
}

/**
 * The person's tags grouped by exact name (case included): the same name in two accounts is one
 * common tag, its colour the one of the oldest row and its id the definition row if there is one,
 * else the oldest account row. Nothing is merged by similarity.
 */
export function commonTags(rows: readonly MailTagRecord[]): CommonTag[] {
  const byName = new Map<string, MailTagRecord[]>();
  for (const row of rows) {
    if (!row.name) continue;
    const list = byName.get(row.name);
    if (list) list.push(row);
    else byName.set(row.name, [row]);
  }
  const out: CommonTag[] = [];
  for (const [name, list] of byName) {
    const sorted = [...list].sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
    const oldest = sorted[0]!;
    const definition = sorted.find((row) => row.account === '') ?? null;
    out.push({
      id: (definition ?? oldest).id,
      name,
      color: oldest.color,
      createdAt: oldest.createdAt,
      definition,
      rows: sorted,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The common tag a reference names: its id, any of its row ids, or its exact name. */
export function findCommon(commons: readonly CommonTag[], ref: string): CommonTag | null {
  const value = ref.trim();
  for (const common of commons) {
    if (common.id === value || common.rows.some((row) => row.id === value)) return common;
  }
  return commons.find((common) => common.name === value) ?? null;
}

/** The row of one common tag in one account, if it was born there. */
export const rowOf = (common: CommonTag, account: string): MailTagRecord | null =>
  common.rows.find((row) => row.account === account) ?? null;
