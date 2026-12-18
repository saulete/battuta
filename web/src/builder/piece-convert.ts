import { libraryView } from '../library.ts';
import { routinesView } from '../routines.ts';
import { recipeRef } from '../recipes.ts';
import type { FieldDraft } from '../../../src/shared/recipes.ts';
import type { T } from '../../../src/shared/i18n/t.ts';

/**
 * Turning a recipe of «Tuya» into a skill or a skill into a recipe (spec 6): what the Library's editor
 * and the «Automatizar» tab share, so neither says it its own way. A recipe and a skill are the same
 * piece of «Tuya», with or without a recipe's marks; the conversion is a change saved through the
 * Library's own save. A kit piece is never converted in place: it is copied to «Tuya» first.
 */

/** How many routines launch this recipe of «Tuya» (a conversion into a skill leaves them without it). */
export function routinesUsing(name: string): number {
  const mine = libraryView.value?.layers.find((l) => l.kind === 'library');
  return routinesView.value.routines.filter((r) => { const ref = recipeRef(r.recipe ?? null); return ref?.name === name && (!ref.layer || ref.layer === mine?.id); }).length;
}

/**
 * The routines that launch this recipe of «Tuya» with a value for one of these fields, by name: a change
 * that takes that field away, or changes its type, leaves them with a value the recipe no longer asks for.
 */
export function routinesFilling(name: string, ids: string[]): string[] {
  if (!ids.length) return [];
  const mine = libraryView.value?.layers.find((l) => l.kind === 'library');
  return routinesView.value.routines.flatMap((r) => {
    const ref = recipeRef(r.recipe ?? null);
    if (ref?.name !== name || (ref.layer && ref.layer !== mine?.id)) return [];
    return ids.some((id) => ref.values?.[id] !== undefined) ? [r.name] : [];
  });
}

/** The fields a change takes away, and those whose type changes (a list of options or free text), against what the piece is now. */
export function fieldChanges(before: FieldDraft[], after: FieldDraft[]): { removed: FieldDraft[]; retyped: FieldDraft[] } {
  return {
    removed: before.filter((o) => !after.some((d) => d.id === o.id)),
    retyped: before.filter((o) => { const d = after.find((x) => x.id === o.id); return !!d && !!d.options?.length !== !!o.options?.length; }),
  };
}

/**
 * How many routines launch a recipe of that name of another layer (the kit, a project): once a skill of
 * «Tuya» with this name becomes a recipe, it is used in its place, so they launch yours from then on.
 */
export function routinesOfOtherLayers(name: string): number {
  const others = new Set((libraryView.value?.layers ?? []).filter((l) => l.kind !== 'library' && l.pieces.some((p) => p.kind === 'skill' && p.name === name && p.recipe)).map((l) => l.id));
  if (!others.size) return 0;
  return routinesView.value.routines.filter((r) => { const ref = recipeRef(r.recipe ?? null); return ref?.name === name && (!ref.layer || others.has(ref.layer)); }).length;
}

/** Another layer (the kit, a project) has a piece of that kind with this name: the converted one is used in its place. */
export function nameElsewhere(name: string, kind: 'recipe' | 'skill'): boolean {
  return !!libraryView.value?.layers.some((l) => l.kind !== 'library' && l.pieces.some((p) => p.kind === 'skill' && p.name === name && p.recipe === (kind === 'recipe')));
}

/**
 * What a save says before it goes, when it loses something: a recipe turned into a skill (every field
 * goes), fields taken away or of another type, the routines that launch it, a piece of that kind with
 * the same name elsewhere. Empty: nothing to ask.
 */
export function conversionWarnings(tr: T, o: { toSkill?: boolean; removed?: string[]; retyped?: string[]; usedBy?: number; routines?: string[]; takesOver?: number; elsewhere?: boolean }): string[] {
  return [
    ...(o.toSkill ? [tr('recipes.editor.warnToSkill')] : []),
    ...(o.removed?.length ? [tr('recipes.editor.warnRemoved', { list: o.removed.join(', ') })] : []),
    ...(o.retyped?.length ? [tr('recipes.editor.warnRetyped', { list: o.retyped.join(', ') })] : []),
    ...(o.usedBy ? [tr('recipes.editor.warnRoutines', { n: o.usedBy })] : []),
    ...(o.routines?.length ? [tr('recipes.editor.warnRoutinesNamed', { list: o.routines.join(', ') })] : []),
    ...(o.takesOver ? [tr('recipes.editor.warnTakesOver', { n: o.takesOver })] : []),
    ...(o.elsewhere && !o.takesOver ? [tr('recipes.editor.warnNameElsewhere')] : []),
  ];
}
