import { signal } from '@preact/signals';

/**
 * A message for a project's new-session box, written and not sent («Prueba esto»): the
 * box of that project takes it once, puts it in its text and focuses it. The person sends it. With no
 * `projectId`, the first box with a project chosen takes it.
 */
export const launchDraft = signal<{ projectId: string | null; text: string } | null>(null);
