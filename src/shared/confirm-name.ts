/**
 * «Borrar el proyecto…»: the name typed matches the project's, the same way on the page
 * and on the server: Unicode NFC on both sides (an «ñ» typed as n + tilde is the same «ñ»), without
 * spaces around, never empty.
 */
export function sameName(typed: string, name: string): boolean {
  const a = typed.normalize('NFC').trim();
  return a !== '' && a === name.normalize('NFC').trim();
}
