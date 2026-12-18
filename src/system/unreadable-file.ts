import { z } from 'zod';

/** `~/.battuta/unreadable.json`: paths, who saw them and since when. Never anything of their content. */
export const UnreadableFileSchema = z.object({
  version: z.literal(1),
  at: z.number(),
  folders: z.array(z.object({ path: z.string(), by: z.array(z.enum(['documents', 'files', 'history'])), since: z.number() })).max(500),
});
export type UnreadableFile = z.infer<typeof UnreadableFileSchema>;
