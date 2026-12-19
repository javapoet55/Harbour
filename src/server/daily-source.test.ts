import { expect, it, vi } from 'vitest';
import type { DiscoveryItem } from '@/lib/listen-discovery';
import { dailySource } from './daily-source';
import { produce } from './daily-mix';
const mocks = vi.hoisted(() => ({ article: vi.fn(), provider: vi.fn() }));
vi.mock('./listen-article', () => ({ fetchArticle: mocks.article }));
vi.mock('./health/telemetry', () => ({ observedFetch: mocks.provider }));
const item: DiscoveryItem = {
  title: 'Example releases Open Agent Safety Platform', publisher: 'CNBC',
  id: 'a'.repeat(64), category: 'business', kind: 'article', language: 'English',
  publishedAt: '2026-12-15', url: 'https://link.cnbc.com/public/123',
};
it('selects only the matching newsletter item and rejects weak matches', async () => {
  const story = 'Example introduced its Open Agent Safety Platform today.';
  const follow = 'Example said its software helps isolate permissions for each new agent.';
  mocks.article.mockResolvedValueOnce({text: ['Markets', story, follow, 'Other news', 'Election results'].join('\n')});
  expect((await dailySource(item))?.text).toBe(story + '\n' + follow);
  mocks.article.mockResolvedValueOnce({text: 'Market report on agent tools.'});
  expect(await dailySource(item)).toBeNull();
});
it('checks archive candidate date and title and uses only the news lead', async () => {
  const pick = {...item, url: 'https://techcrunch.com/2026/12/', title: 'Cloud outage ends'};
  mocks.article.mockResolvedValueOnce({title: 'Cloud outage ends | TechCrunch', text: 'One\nTwo\nThree\nFour\nTopics\nSidebar'});
  expect((await dailySource(pick))?.text).toBe('One\nTwo\nThree');
  expect(mocks.article).toHaveBeenLastCalledWith('https://techcrunch.com/2026/12/15/cloud-outage-ends/');
  mocks.article.mockResolvedValueOnce({title: 'December 2026 | TechCrunch', text:'Archive'});
  expect(await dailySource(pick)).toBeNull();
  expect(await dailySource({...pick,publishedAt:'2026-11-30'})).toBeNull();
});
it('still screens the selected story before any provider request', async () => {
  mocks.article.mockResolvedValueOnce({text: item.title + ' in election campaign'});
  await expect(produce(item, 0, 1, undefined, 'test')).rejects.toThrow('Restricted story');
  expect(mocks.provider).not.toHaveBeenCalled();
});

it('uses incident reporting language and screens every turn before speech', async () => {
  const pick = {...item, title: 'Example reports outage after cyberattacks'};
  mocks.article.mockResolvedValueOnce({text: pick.title + ' at several service centers today.'});
  mocks.provider.mockImplementationOnce(async (_url, opts) => {
    const body = JSON.parse(opts.body);
    expect(body.instructions).toContain('technical incident report');
    expect(body.text.format.schema.properties.turns).toMatchObject({minItems:4, maxItems:4});
    return Response.json({status:'completed', output:[{type:'message',content:[{
      type:'output_text',text:JSON.stringify({turns:['Welcome','There were attacks.','Why?','Details']})
    }]}]});
  });
  await expect(produce(pick, 1, 2, undefined, 'test')).rejects.toThrow('restricted_dialogue');
  expect(mocks.provider).toHaveBeenCalledTimes(1);
});
