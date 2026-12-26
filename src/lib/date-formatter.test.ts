import { expect, it } from 'vitest';
import { dateFormatter } from './date-formatter';

it('reuses matching calendar formats without mixing zones, locales or DST offsets', () => {
  const options = { timeZone: 'America/Los_Angeles', hour: '2-digit', hourCycle: 'h23' } as const;
  const la = dateFormatter('en-US', options);
  expect(dateFormatter('en-US', { ...options })).toBe(la);
  expect(dateFormatter('fr', options)).not.toBe(la);
  expect(dateFormatter('en-US', { ...options, timeZone: 'UTC' })).not.toBe(la);
  expect(la.format(new Date('2026-03-08T09:00Z'))).toBe('01');
  expect(la.format(new Date('2026-03-08T10:00Z'))).toBe('03');
});
