import { expect, it } from 'vitest';
import { activeDelta } from './active-delta';

it('transfers only new and edited rows while retaining order and removing deleted rows', () => {
  const rows = ['a','b','c'].map(id => ({id, project: {name:'work'}}));
  const initial = activeDelta('user', rows, 'initial');
  const header = initial.activeVersions.join(',');
  expect(activeDelta('user', rows, header).tasks).toEqual([]);
  expect(activeDelta('other', rows, header).tasks).toHaveLength(3);
  const next = activeDelta('user', [rows[2], {id:'a',project:{name:'home'}}, {id:'d', project:null}], header);
  expect(next.tasks.map(row => row.id)).toEqual(['a','d']);
  expect(next.activeVersions).toEqual([initial.activeVersions[2], ...next.tasks.map(row => row.syncVersion)]);
});
