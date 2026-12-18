import { DEFAULT_ROUTES, SKINS, type PlanOptions, type Scheme, type Skin } from './plan.ts';

const DEFAULT_NAMES = DEFAULT_ROUTES.map((route) => route.name).join(', ');

const USAGE = [
  'Usage: node scripts/design-shots.ts --out <folder> [options]',
  '',
  '  --out <folder>     where the captures go (one folder per capture)',
  '  --skins <list>     warm, corp, terra (default: all three)',
  '  --light-only       skip the dark theme',
  '  --routes <list>    screen names or route paths, comma separated',
  `                     (default: ${DEFAULT_NAMES})`,
  '                     A path may use ${project}, ${session} and ${document}.',
  '  --help             this text',
].join('\n');

/** A use of the command line that ends the run with `code` (0 is `--help`). */
export class UsageError extends Error {
  code: number;
  constructor(message: string, code: number) {
    super(message);
    this.name = 'UsageError';
    this.code = code;
  }
}

export interface Options extends PlanOptions {
  out: string;
}

const list = (value: string, flag: string): string[] => {
  const values = value.split(',').map((item) => item.trim()).filter(Boolean);
  if (!values.length) throw new UsageError(`${flag} needs at least one value`, 2);
  return values;
};

const skinsOf = (value: string): Skin[] => {
  const values = list(value, '--skins');
  const known = SKINS as readonly string[];
  const unknown = values.filter((item) => !known.includes(item));
  if (unknown.length) throw new UsageError(`unknown skin: ${unknown.join(', ')} (known: ${SKINS.join(', ')})`, 2);
  return [...new Set(values as Skin[])];
};

/** The command line, or a `UsageError` that says what is wrong and with which exit code. */
export function parseArgs(argv: readonly string[]): Options {
  let out: string | undefined;
  let skins: Skin[] = [...SKINS];
  let schemes: Scheme[] = ['light', 'dark'];
  let routes: string[] | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === '--out' || arg === '--skins' || arg === '--routes') {
      const value = argv[++i];
      if (!value) throw new UsageError(`${arg} needs a value`, 2);
      if (arg === '--out') out = value;
      else if (arg === '--skins') skins = skinsOf(value);
      else routes = list(value, '--routes');
    } else if (arg === '--light-only') schemes = ['light'];
    else if (arg === '--help' || arg === '-h') throw new UsageError(USAGE, 0);
    else throw new UsageError(`unknown option: ${arg}`, 2);
  }
  if (!out) throw new UsageError('--out <folder> is required', 2);
  return { out, skins, schemes, routes: routes ?? DEFAULT_ROUTES.map((route) => route.name) };
}
