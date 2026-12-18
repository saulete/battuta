import type { AssistantId } from '../../shared/assistants.ts';
import { TIER_GROUPS, type LevelId, type TierFamily } from '../../shared/levels.ts';
import { parseRef } from '../../shared/models.ts';

interface Rule extends TierFamily { match: readonly RegExp[] }

/**
 * The model families each level is for, by provider group (spec 6, phase 2). It goes by family, not
 * by version: `haiku` covers every Haiku the catalogues have, and a family that no configured
 * catalogue lists is simply not suggested. The public column for `open` is «Modelos abiertos».
 */
const RULES: Readonly<Record<LevelId, readonly Rule[]>> = {
  superior: [
    { group: 'anthropic', label: 'Claude Fable', match: [/\bfable\b/] },
    { group: 'openai', label: 'GPT Astra', match: [/\bastra\b/] },
    { group: 'google', label: 'Gemini Pro / Carbon', match: [/\bgemini\b.*\bpro\b/, /\bcarbon\b/] },
    { group: 'open', label: 'GLM Flagship / Kimi Pro', match: [/\bglm\b.*(?:flagship|max|plus|5(?:[.-]|$))/, /\bkimi\b.*(?:pro|k2)/] },
  ],
  advanced: [
    { group: 'anthropic', label: 'Claude Opus', match: [/\bopus\b/] },
    { group: 'openai', label: 'GPT Sol', match: [/\bsol\b/] },
    { group: 'google', label: 'Gemini Neon', match: [/\bneon\b/] },
    { group: 'open', label: 'Qwen Max / Mistral Large / Kimi', match: [/\bqwen[\d.]*[-_ ]*max\b/, /\bmistral\b.*\blarge\b/, /\bkimi\b(?!.*(?:pro|k2))/] },
  ],
  normal: [
    { group: 'anthropic', label: 'Claude Sonnet', match: [/\bsonnet\b/] },
    { group: 'openai', label: 'GPT Terra', match: [/\bterra\b/] },
    { group: 'google', label: 'Gemini Flash', match: [/\bgemini\b.*\bflash\b(?!.*lite)/] },
    { group: 'open', label: 'DeepSeek Flash / GLM / MiMo Pro', match: [/\bdeepseek\b.*\bflash\b/, /\bglm\b(?!.*(?:flagship|max|plus|5(?:[.-]|$)))/, /\bmimo\b.*\bpro\b/] },
  ],
  fast: [
    { group: 'anthropic', label: 'Claude Haiku', match: [/\bhaiku\b/] },
    { group: 'openai', label: 'GPT Luna', match: [/\bluna\b/] },
    { group: 'google', label: 'Gemini Flash-Lite', match: [/\bflash\b.*\blite\b/, /\bgemini\b.*\blite\b/] },
    { group: 'open', label: 'Qwen MoE / Gemma', match: [/\bqwen\b.*\bmoe\b/, /\bgemma\b/] },
  ],
};

/** The families of a level, for the guide and Ajustes' help table. */
export function tierFamilies(level: LevelId): readonly TierFamily[] {
  return RULES[level].map(({ group, label }) => ({ group, label }));
}

/** The family of a reference that belongs to that level, or null. It goes by the model part, never the provider. */
export function matchTier(level: LevelId, ref: string): TierFamily | null {
  const model = parseRef(ref).model.toLowerCase();
  for (const rule of RULES[level]) if (rule.match.some((re) => re.test(model))) return { group: rule.group, label: rule.label };
  return null;
}

/**
 * The configured models of a level for one assistant, in the order the catalogues give them. The
 * caller passes only the references of the configured providers and Claude's cached catalogue; an
 * unmatched pattern adds nothing, and a model the assistant does not serve is left out.
 */
export function suggestTierModels(level: LevelId, refs: readonly string[], serves: (ref: string, assistant: AssistantId) => boolean, assistant: AssistantId): string[] {
  const seen = new Set<string>();
  return refs.filter((ref) => {
    if (seen.has(ref) || !matchTier(level, ref) || !serves(ref, assistant)) return false;
    seen.add(ref);
    return true;
  });
}

