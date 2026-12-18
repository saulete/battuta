import type { VNode } from 'preact';
import { MailLayout } from '../components/mail/index.ts';

/**
 * Correo (issue 320): `#/mail` is the list and `#/mail/:id` one thread, in the same work area beside
 * the folders; on a phone one pane at a time, the folders in a drawer. `openMail` is the only door;
 * both panes stay mounted, so the list keeps its selection and its place.
 */
export function MailScreen(): VNode {
  return <MailLayout />;
}
