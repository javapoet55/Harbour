import { expect, it } from 'vitest';
import { itemInput } from './domain';

it('saves custom categories with optional unit prices', () => {
  const item = { id: '620f5ea6-6bb3-45d6-b07c-f14df7235a88', name: 'Toor dhal' };
  expect(itemInput.parse(item).category).toBe('Other');
  for (const priceCents of [0, 499, null]) {
    expect(itemInput.parse({ ...item, category: ' Pulses ', priceCents }))
      .toMatchObject({ category: 'Pulses', priceCents });
  }
  for (const category of [' ', 'ALL', 'a\nb', 'x'.repeat(81)]) {
    expect(itemInput.safeParse({ ...item, category }).success).toBe(false);
  }
});
