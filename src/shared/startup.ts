const DETAIL_MAX = 4000;

/**
 * The raw engine text shown under «Detalle»: the reason, never an
 * identity or a key. It is redacted on the server before it is stored in a chat item and again in
 * the page, and never longer than 4,000 characters.
 */
export function redactDetail(text: string): string {
  return redactSecrets(text).slice(0, DETAIL_MAX);
}

/** The same without the cut, for a text whose end matters (an order somebody approves). */
export function redactSecrets(text: string): string {
  return text
    // Bounded, as the key's name below starts only where its word does: a long run without spaces (a file's
    // content) would otherwise be tried again from each letter and hold the server for seconds.
    .replace(/[\w.+-]{1,64}@[\w.-]+\.\w+/g, '[correo]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, 'sk-…')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer …')
    // Other providers' key shapes, and a key written as a setting or a header.
    .replace(/\b(gsk_|xai-|AIza|ghp_|gho_|github_pat_|hf_)[A-Za-z0-9_-]{8,}/g, '$1…')
    // The key word may be written with a space, a hyphen or an underscore («API key: …»); only the value
    // after its «:» or «=» is hidden, never a message that just names it («private key file not found»).
    .replace(/(?<![\w-])([\w-]*(?:api[\s_-]?key|auth[\s_-]?token|access[\s_-]?token|private[\s_-]?key|secret|password)["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, '$1…');
}

/**
 * What «Detalle» says for a failure: the error's own message and the stderr tail, the one not said
 * twice when it already holds the other; redacted and cut like any detail. Empty when there is nothing.
 */
export function composeDetail(message?: string | null, stderr?: string | null): string {
  const m = (message ?? '').trim();
  const s = (stderr ?? '').trim();
  if (!s || s.includes(m)) return redactDetail(s || m);
  if (!m || m.includes(s)) return redactDetail(m);
  // Too long for both: the message gives way, so the stderr's last lines (the useful ones) stay.
  const room = DETAIL_MAX - s.length - 2;
  const head = m.length <= room ? m : `${m.slice(0, Math.max(200, room - 1))}…`;
  return redactDetail(`${head}\n\n${s}`);
}
