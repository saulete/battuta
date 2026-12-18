import { signal } from '@preact/signals';

/**
 * A message for a project's new-session box, written and not sent («Prueba esto»): the
 * box of that project takes it once, puts it in its text and focuses it. The person sends it.
 */
export const launchDraft = signal<{ projectId: string; text: string } | null>(null);
