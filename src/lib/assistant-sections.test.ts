import { describe, expect, it } from 'vitest';
import { splitSectionItem } from './assistant-sections';

describe('assistant section task rows', () => {
  it('keeps each ranked focus task beside its number', () => {
    const tasks = ['1. Submit Orlando HOA form — overdue', '2. Pay for Atlanta HOA — overdue', '3. Update resume — overdue'];
    expect(tasks.flatMap(splitSectionItem)).toEqual(tasks);
  });

  it('does not split task titles at abbreviations, sentences or separators', () => {
    const task = '1. Call Dr. Smith · Review paperwork; Bring ID. Confirm the appointment.';
    expect(splitSectionItem(task)).toEqual([task]);
  });

  it('leaves long task rows intact for the browser to wrap', () => {
    const task = `1. Review ${'the project documentation and outstanding follow-ups '.repeat(5)}— overdue`;
    expect(splitSectionItem(task)).toEqual([task]);
  });

  it('normalizes whitespace without separating the rank and task', () => {
    expect(splitSectionItem('  1.\nSubmit Orlando HOA form  ')).toEqual(['1. Submit Orlando HOA form']);
    expect(splitSectionItem(' \n ')).toEqual([]);
  });
});
