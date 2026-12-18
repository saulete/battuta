import { useEffect, useState } from 'preact/hooks';
import { api } from '../api.ts';
import { connectorName } from '../connectors.ts';

/**
 * A connector's «Permitir siempre» rule is kept as `connector:<id>:<tool>`, and Ajustes › Permisos
 * says it in the person's words: the connector's name on screen and a short line of what the tool
 * does. The technical name stays in the row's title, so nothing is lost.
 */

/** What a rule names, when the connectors' view knows it. */
export interface RuleName { connector: string; tool?: string }

/** The first sentence of what a tool does, short enough for a row. */
const shortOf = (text: string): string => {
  const first = text.split(/(?<=\.)\s|\n/)[0]?.trim() || text;
  return first.length > 60 ? `${first.slice(0, 57).trimEnd()}…` : first;
};

/** The connector names and tool lines of the rules on screen, read once per list of rules. */
export function useConnectorRuleNames(rules: readonly { kind?: string }[] | null): Record<string, RuleName> {
  const [named, setNamed] = useState<Record<string, RuleName>>({});
  const wants = !!rules?.some((r) => r.kind === 'connector' || r.kind === 'page-source');
  useEffect(() => {
    if (!wants) { setNamed({}); return; }
    let live = true;
    api.connectors.view().then((v) => {
      if (!live) return;
      const out: Record<string, RuleName> = {};
      for (const c of v.connectors) {
        const name = connectorName(c, v);
        out[c.name] = { connector: name };
        for (const tool of c.tools) out[`${c.name}\u0000${tool.name}`] = { connector: name, ...(tool.description ? { tool: shortOf(tool.description) } : {}) };
      }
      setNamed(out);
    }, () => setNamed({}));
    return () => { live = false; };
  }, [wants, rules]);
  return named;
}

/** The name a `connector:<id>:<tool>` rule (or a page source's, `page-source:<id>:<tool>`) has on screen, if it has one. */
export function namedOf(rule: string, named: Record<string, RuleName>): RuleName | undefined {
  const m = /^(?:connector|page-source):([^:]+):(.*)$/.exec(rule);
  if (!m) return undefined;
  return (m[2] === '*' ? named[m[1]!] : named[`${m[1]}\u0000${m[2]}`] ?? named[m[1]!]);
}
