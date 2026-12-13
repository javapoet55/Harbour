import { describe, expect, it } from 'vitest';
import { buildConversationalTurn, stripInlineMarkdown } from './conversational-agent';

describe('stripInlineMarkdown', () => {
  it('removes bold, italic and code markers but keeps the words', () => {
    expect(stripInlineMarkdown('You have **3 tasks** due, *starting* with `Call Mom`.')).toBe('You have 3 tasks due, starting with Call Mom.');
    expect(stripInlineMarkdown('**Next action:** review the ``draft``')).toBe('Next action: review the draft');
  });

  it('drops unpaired bold and backtick markers', () => {
    expect(stripInlineMarkdown('Finish the **report today')).toBe('Finish the report today');
    expect(stripInlineMarkdown('Open `settings')).toBe('Open settings');
  });

  it('leaves plain text and lone asterisks alone', () => {
    expect(stripInlineMarkdown('Move it to 3 pm tomorrow.')).toBe('Move it to 3 pm tomorrow.');
    expect(stripInlineMarkdown('Budget 2 * 30 minutes')).toBe('Budget 2 * 30 minutes');
    expect(stripInlineMarkdown('snake_case_name stays')).toBe('snake_case_name stays');
  });
});


describe('conversational answer presentation', () => {
  const plan = {
    interpretation: 'The user wants to know how many tasks are scheduled today.',
    response: 'You have 3 tasks today: 2 planned and 1 completed.',
    response_sections: [{ title: "Today's tasks", items: ['Call the dentist', 'Review the draft', 'Send the invoice'] }],
    needs_clarification: false,
    clarification_question: null,
    actions: [],
    memory_updates: [],
  };

  it('displays the answer rather than internal intent narration and preserves task groups', () => {
    const result = buildConversationalTurn(plan);
    expect(result.visual.summary).toBe(plan.response);
    expect(result.visual.summary).not.toContain('The user wants');
    expect(result.visual.sections).toEqual(plan.response_sections);
  });

  it('displays the clarification question when details are missing', () => {
    const result = buildConversationalTurn({ ...plan, needs_clarification: true, clarification_question: 'Which task should I move?', response_sections: [] });
    expect(result.visual.summary).toBe('Which task should I move?');
    expect(result.confirmation).toBeUndefined();
  });
});
