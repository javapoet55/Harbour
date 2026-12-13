import { detectPolicyViolation } from './llm-guard';

export const DEFAULT_ASSISTANT_PROMPTS = ['What should I focus on today?', 'Which tasks need my attention next?', 'Where can I find free time tomorrow?'];

/** Keep exactly three distinct buttons through loading or invalid model output. */
export function normalizeAssistantPrompts(value: unknown, fallback = DEFAULT_ASSISTANT_PROMPTS): string[] {
  const prompts: string[] = [];
  for (const item of [...(Array.isArray(value) ? value : []), ...fallback, ...DEFAULT_ASSISTANT_PROMPTS]) {
    if (typeof item !== 'string') continue;
    const prompt = item.trim().replace(/\s+/g, ' ');
    if (!prompt || prompt.length > 100 || detectPolicyViolation(prompt)) continue;
    if (!prompts.some((existing) => existing.toLowerCase() === prompt.toLowerCase())) prompts.push(prompt);
    if (prompts.length === 3) break;
  }
  return prompts;
}
