import { expect, it } from 'vitest';
import { normalizeAssistantPrompts } from './assistant-prompts';

it('supplies three distinct prompts for missing, duplicate, unsafe or oversized suggestions', () => {
  const result = normalizeAssistantPrompts(['Plan my tasks today', 'plan my tasks today', 'x'.repeat(101), 'Who is the president?', null]);
  expect(result).toHaveLength(3);
  expect(new Set(result.map((item) => item.toLowerCase())).size).toBe(3);
  expect(result[0]).toBe('Plan my tasks today');
  expect(normalizeAssistantPrompts(null)).toHaveLength(3);
});

it('preserves three valid contextual prompts in order', () => {
  const prompts = ['Help me plan my tasks tomorrow.', 'Which tasks are due soon?', 'Find free time in my schedule.'];
  expect(normalizeAssistantPrompts(prompts)).toEqual(prompts);
});
