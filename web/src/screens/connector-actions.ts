import type { Key } from '../../../src/shared/i18n/t.ts';

/** One action of Ajustes › Conectores: what it answered, or a failure the caller maps. */
export interface ActResult { ok: boolean; result?: unknown; error?: unknown }
export interface ActTask { (): Promise<unknown> }
export interface Act { (key: string, fn: ActTask, done?: Key): Promise<ActResult> }
