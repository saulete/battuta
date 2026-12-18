import { z } from 'zod';
import { ASSISTANTS } from '../../shared/assistants.ts';
import { LEVELS, LEVEL_TYPES } from '../../shared/levels.ts';
import { PERMISSION_MODES } from '../sessions-file.ts';

/** One reserve: a model reference or another level, never both and never neither. */
const ReservationSchema = z.object({
  model: z.string().min(1).max(300).optional(),
  level: z.enum(LEVELS).optional(),
}).strict().refine((r) => (r.model === undefined) !== (r.level === undefined), { message: 'one of model or level' });

/** A level's variant for one assistant; every field is optional so an older file and a new one agree. */
export const LevelVariantSchema = z.object({
  model: z.string().min(1).max(300).nullable().optional(),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).nullable().optional(),
  ultracode: z.boolean().optional(),
  reservations: z.array(ReservationSchema).max(10).optional(),
  permissionMode: z.enum(PERMISSION_MODES).optional(),
}).strict();
export type StoredVariant = z.infer<typeof LevelVariantSchema>;

/** The person's own name and phrase for a level; absent fields use the page's text. */
export const LevelLabelSchema = z.object({
  name: z.string().trim().min(1).max(40).optional(),
  phrase: z.string().trim().min(1).max(200).optional(),
}).strict();
export type StoredLabel = z.infer<typeof LevelLabelSchema>;

const ByAssistant = z.partialRecord(z.enum(ASSISTANTS), LevelVariantSchema).optional();

const Body = z.object({
  fast: ByAssistant,
  normal: ByAssistant,
  advanced: ByAssistant,
  superior: ByAssistant,
  types: z.partialRecord(z.enum(LEVEL_TYPES), z.enum(LEVELS)).optional(),
  labels: z.partialRecord(z.enum(LEVELS), LevelLabelSchema).optional(),
}).strict();

/** `levels` in settings.json: optional, tolerant, and unknown values never take the whole file down. */
export const LevelsSchema = Body;
export type StoredLevels = z.infer<typeof LevelsSchema>;
export type StoredReservation = z.infer<typeof ReservationSchema>;
