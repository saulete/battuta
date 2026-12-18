import type { PageWarning, WarningCode } from './types.ts';

/**
 * A warning in plain English for the session that wrote the recipe (the tool's answer); the box says
 * the same in the reader's language (`pages.warn.*`). Each one names its place and how to fix it.
 */
const TEXT: Record<WarningCode, (v: Record<string, string | number>) => string> = {
  'not-page': () => 'this is not a page file (it needs `battuta_page`, `recipe` and `data`)',
  'newer-format': (v) => `written in a newer page format (${v.version}); parts of it may not be drawn`,
  'not-object': () => 'must be an object',
  'missing-field': (v) => `\`${v.field}\` is missing`,
  'unknown-field': (v) => `\`${v.field}\` is not a field here; the fields are: ${v.allowed}`,
  'bad-type': (v) => `\`${v.field}\` must be ${v.expected === 'list' ? 'a list' : 'a non-empty text'}`,
  'bad-value': (v) => `\`${v.field}\` cannot be «${v.value}»; it can be: ${v.allowed}`,
  'unknown-template': (v) => `there is no template «${v.value}»; the templates are: ${v.allowed}`,
  'too-deep': (v) => `a page can hold another page in a tab, ${v.max} levels at most`,
  'no-tabs': () => 'a page needs at least one tab',
  'duplicate-tab': (v) => `two tabs have the id «${v.value}»`,
  'tab-content': () => 'a tab has either `blocks` or a `page`, not both and not neither',
  'unknown-block': (v) => `there is no block «${v.value}»; the blocks are: ${v.allowed}`,
  'no-sheet': () => 'the page has no data from its spreadsheet',
  'unknown-column': (v) => `${v.source ? `the source «${v.source}»` : 'the sheet'} has no column «${v.column}»; its columns are: ${v.columns}`,
  'not-number-column': (v) => `the column «${v.column}» does not hold numbers`,
  'not-date-column': (v) => `the column «${v.column}» does not hold dates`,
  'bad-time-zone': (v) => `«${v.value}» is not a time zone name (as Europe/Madrid or America/Bogota)`,
  'duplicate-source': (v) => `two sources have the id «${v.value}»`,
  'two-sources': () => 'a panel reads either `sources` or the one sheet of `source` and `date`, not both',
  'no-data': () => 'Battuta has no rows of this source: it could not be read',
  'key-argument': (v) => `«${v.name}» looks like a key: a key never goes in a recipe (it travels with the page); the connector keeps its own`,
  'bad-url': (v) => `«${v.value}» is not an address Battuta asks: https (http only on this computer), with no name or password in it`,
  'secret-outside-header': () => 'a key goes only in a header (or a program\'s `env`), named as {{secret:<name>}}: never in the address, the body, a connector\'s arguments or a program\'s command',
  'script-env': (v) => `«${v.name}»: a program's \`env\` only carries keys named as {{secret:<name>}}; anything else goes in its command`,
  'bad-placeholder': (v) => `«${v.value}» is not one of the dates a call may carry: {{today}}, {{month_start}} or {{year_start}}, moved as {{today-90d}} or {{year_start-1y}}, written |iso, |yyyymmdd or |unix`,
  'unknown-source': (v) => `there is no source «${v.value}»; the sources are: ${v.allowed}`,
  'no-source': (v) => `this panel has several sources: say which one with \`source\` (${v.allowed}), or give its tab a \`source\``,
  'no-date': (v) => `grouping by ${v.by} needs a \`date\` in each source it reads`,
  'unit-missing': (v) => `the figures are money, but the column «${v.column}» has no unit: declare it in its source's \`units\` ({ unit: "EUR", vat: "excluded" })`,
  'unit-mismatch': (v) => `«${v.a}» and «${v.b}» cannot be put together: they are not the same unit`,
  'vat-mismatch': (v) => `one side's amounts carry VAT (${v.a}) and the other's do not (${v.b}): take it off one of them with \`net: true\``,
  'period-order': (v) => `the period starts after it ends: \`from\` (${v.from}) is later than \`to\` (${v.to})`,
  'two-period-filters': (v) => `a panel has one filter of its period: «${v.a}» or «${v.b}», not both`,
  'months-with-period': (v) => `the \`months\` filter chooses months of the year, but the panel's \`period\` is ${v.period}: use a \`range\` filter instead`,
  'no-hours': (v) => `grouping by hour needs dates with their time (2026-12-14T09:30) in «${v.column}»; its dates have none`,
  'net-without-rate': (v) => `\`net\` takes VAT off, but «${v.column}» is not declared with VAT and its \`vat_rate\` in its source's \`units\``,
  'funnel-grows': (v) => `the step «${v.step}» is larger than «${v.before}», the one before: a funnel's steps must narrow (use steps of the same path, or an indicators block with rates)`,
};

export function warningText(w: PageWarning): string {
  const where = w.at ? `${w.at}${w.block ? ` («${w.block}»)` : ''}: ` : '';
  return `${where}${TEXT[w.code](w.vars ?? {})}`;
}
