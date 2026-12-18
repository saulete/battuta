/**
 * The screens `battuta open --to <screen>` may land on (spec 4): `<screen>[/<id>[/<tab>]]`, and a
 * cloud run's screen, `routines/n-<id>/runs/<runId>` (spec 6). Nothing else gets a fourth part.
 * Shared by the command that makes the link and the page that reads it.
 */
export const OPEN_TO = /^(?:[a-z-]+(?:\/[A-Za-z0-9_-]+(?:\/[a-z]+)?)?|routines\/n-[A-Za-z0-9_-]+\/runs\/[A-Za-z0-9_-]+)$/;
