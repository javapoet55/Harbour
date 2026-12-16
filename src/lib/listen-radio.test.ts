import { describe, expect, it } from 'vitest';
import { radioLead, defaults, editionFor, headline, lineup, restore } from './listen-radio';
import type { DiscoveryItem, DiscoveryData } from './listen-discovery';
const item = (id: string, patch: Partial<DiscoveryItem> = {}): DiscoveryItem => ({
  id,
  title: 'Story ' + id,
  category: 'ai',
  url: 'https://example.org/' + id,
  publisher: 'Daily',
  language: 'English',
  kind: 'article',
  publishedAt: '2026-12-15',
  ...patch,
});
function feed(ai: DiscoveryItem[], tech: DiscoveryItem[] = []): DiscoveryData {
  return {
    language: 'Any language',
    interests: ['ai', 'tech'],
    feeds: [
      { category: 'ai', status: 'Today', day: null, items: ai },
      { category: 'tech', status: 'Today', day: null, items: tech },
    ],
    saved: [],
  };
}
describe('My AI Radio', () => {
  it('preserves ranking within topics while interleaving and bounding the lineup', () => {
    expect(lineup(feed([item('a'), item('b')], [item('c'), item('d')]), 3).map((i) => i.id)).toEqual([
      'a',
      'c',
      'b',
    ]);
  });
  it('matches only followed topics and selected language', () => {
    const data = feed([item('a', { language: 'Tamil' }), item('b')], [item('c', { language: 'Tamil' })]);
    expect(lineup({ ...data, interests: ['ai'], language: 'Tamil' }, 5)).toEqual([data.feeds[0].items[0]]);
  });
  it('avoids duplicate links, headlines and syndicated story keys', () => {
    const data = feed(
      [item('a', { storyKey: 'launch' }), item('b', { url: 'https://example.org/a?ref=two' })],
      [item('c', { storyKey: 'launch' }), item('d', { title: 'STORY A!' }), item('e')],
    );
    expect(lineup(data, 8).map((i) => i.id)).toEqual(['a', 'e']);
  });
  it('never attempts to narrate external audio or video', () => {
    expect(lineup(feed([item('a', { kind: 'audio' }), item('b', { kind: 'video' })]), 5)).toEqual([]);
    expect(lineup(feed([]), 5)).toEqual([]);
  });
  it('announces the publisher with each headline', () => expect(headline(item('a'))).toBe('Daily. Story a'));
  it('resumes only an unchanged sequence in the same format', () => {
    const id = editionFor([item('a'), item('b')], 'headline');
    expect(editionFor([item('b'), item('a')], 'headline')).not.toBe(id);
    expect(editionFor([item('a'), item('b')], 'brief')).not.toBe(id);
    const value = { ...defaults, cursor: 1, edition: id };
    expect(restore(JSON.stringify(value))).toEqual(value);
  });
  it('defaults to unpaid headlines when storage is unavailable or corrupt', () => {
    for (const raw of [null, 'bad', JSON.stringify({ ...defaults, format: 'brief', cursor: 999 })])
      expect(restore(raw)).toEqual(defaults);
  });
});

it('rotates the lead topic across successive editions for short mixes', () => {
  const data = feed([item('a')], [item('b')]);
  function first(day: string) {
    return lineup({ ...data, feeds: data.feeds.map((f) => ({ ...f, day })) }, 1)[0].id;
  }
  expect(first('2026-12-14')).not.toBe(first('2026-12-15'));
});
it('introduces a station once in the language of the first story', () => {
  for (const language of ['English', 'Spanish', 'Tamil', 'Hindi']) {
    const story = item('a', { language });
    expect(radioLead(story, 0)).not.toEqual(headline(story));
    expect(radioLead(story, 1)).toEqual(headline(story));
  }
});
