import { expect, it } from 'vitest';
import { sameVoiceTitle } from './duplicate';

it('compares resolved subjects without conflating names, quantities or negations', () => {
  expect(sameVoiceTitle('Book a haircut appointment', 'Hair cut')).toBe(true);
  expect(sameVoiceTitle('Dentist visit', 'Dentist appointment')).toBe(true);
  expect(sameVoiceTitle('Call Alex', 'Call Alexa')).toBe(false);
  expect(sameVoiceTitle('Buy 12 pens', 'Buy 2 pens')).toBe(false);
  expect(sameVoiceTitle('Pay bill', 'Do not pay bill')).toBe(false);
});
