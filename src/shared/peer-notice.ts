/**
 * The two shapes Battuta sends when a session that answers to another finishes
 * (`engine.childAnswered`, in Spanish and English): a message from that session, not from the
 * person. The name between «» is the session's.
 */
const PEER_NOTICE = [/^La sesión «([^»]*)» \(que te responde\) ha terminado:/, /^The session «([^»]*)» \(which answers to you\) has finished:/];

/** The name of the session a forwarded answer comes from, or null when the text is not one. */
export function peerNoticeFrom(text: string): string | null {
  for (const re of PEER_NOTICE) {
    const m = re.exec(text);
    if (m) return m[1]!;
  }
  return null;
}
