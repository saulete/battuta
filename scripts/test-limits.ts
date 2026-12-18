/**
 * How long the tests may go without an end, shared by the watchdog of each test file
 * (test/watchdog.ts) and `npm run check` (scripts/check.ts). A test file still alive past
 * FILE_MAX is stopped and fails; a test step that writes nothing for SILENT_MAX is stopped and
 * fails. The file's limit always comes first, so the message that names the file is the one seen.
 * Both count awake time (the timers' clock): a computer that sleeps does not trip them.
 */
export const FILE_MAX_DEFAULT_MS = 10 * 60_000;
export const SILENT_MAX_DEFAULT_MIN = 15;
/** No limit may be turned into «none»: a value past these, like zero or a word, is the default. */
const FILE_MAX_CEILING_MS = 6 * 3_600_000;
const SILENT_MAX_CEILING_MIN = 6 * 60;

/** A positive finite number up to `max`; anything else (empty, zero, negative, Infinity, a word) is `fallback`. */
export function positive(value: string | undefined, fallback: number, max: number): number {
  const n = Number(value);
  return value !== undefined && value.trim() !== '' && Number.isFinite(n) && n > 0 && n <= max ? n : fallback;
}

export interface TestLimits {
  fileMaxMs: number;
  silentMaxMs: number;
  /** Set when the variables asked for a file limit that would not come first: both defaults are used. */
  warning: string | null;
}

export function testLimits(env: NodeJS.ProcessEnv): TestLimits {
  const fileMaxMs = positive(env.BATTUTA_TEST_FILE_MAX_MS, FILE_MAX_DEFAULT_MS, FILE_MAX_CEILING_MS);
  const silentMaxMs = positive(env.BATTUTA_CHECK_SILENT_MIN, SILENT_MAX_DEFAULT_MIN, SILENT_MAX_CEILING_MIN) * 60_000;
  if (fileMaxMs < silentMaxMs) return { fileMaxMs, silentMaxMs, warning: null };
  return {
    fileMaxMs: FILE_MAX_DEFAULT_MS,
    silentMaxMs: SILENT_MAX_DEFAULT_MIN * 60_000,
    warning: `BATTUTA_TEST_FILE_MAX_MS (${fileMaxMs} ms) must stay under BATTUTA_CHECK_SILENT_MIN (${silentMaxMs / 60_000} min); using ${FILE_MAX_DEFAULT_MS} ms and ${SILENT_MAX_DEFAULT_MIN} min.`,
  };
}
