import type { DiscoveryItem } from './listen-discovery';
import type { Station } from './listen-radio';
import { slots } from './radio-plan';

export const stations = [
  {
    id: 'morning',
    title: 'Morning AI Brief',
    description: 'Top five AI developments',
    minutes: 5,
    colors: ['#482080', '#f19763'],
  },
  {
    id: 'breaking',
    title: 'Breaking Tech',
    description: 'Urgent technology updates',
    minutes: 3,
    colors: ['#9c1546', '#f6703e'],
  },
  {
    id: 'agents',
    title: 'AI Agents Today',
    description: 'Agents, automation and MCP',
    minutes: 7,
    colors: ['#42239a', '#9761ff'],
  },
  {
    id: 'developer',
    title: 'Developer Daily',
    description: 'Coding tools and engineering',
    minutes: 10,
    colors: ['#093972', '#1c9cb5'],
  },
  {
    id: 'enterprise',
    title: 'Enterprise AI Brief',
    description: 'Adoption and business strategy',
    minutes: 10,
    colors: ['#243880', '#608bfb'],
  },
  {
    id: 'startup',
    title: 'Startup Watch',
    description: 'Funding and emerging companies',
    minutes: 5,
    colors: ['#8f284a', '#ed8350'],
  },
  {
    id: 'research',
    title: 'AI Deep Dive',
    description: 'Research and breakthroughs',
    minutes: 15,
    colors: ['#422278', '#aa4fbb'],
  },
  {
    id: 'podcasts',
    title: 'AI Podcast Picks',
    description: 'Original podcast episodes',
    minutes: 20,
    colors: ['#0b515c', '#249c84'],
  },
  {
    id: 'evening',
    title: 'Evening Tech Recap',
    description: 'Developments since morning',
    minutes: 7,
    colors: ['#1b2056', '#8561dc'],
  },
  {
    id: 'weekly',
    title: 'Weekly AI Roundup',
    description: 'The biggest AI stories of the week',
    minutes: 20,
    colors: ['#34327d', '#557fe5'],
  },
] as const;
export type Channel = (typeof stations)[number];
export type StationId = Channel['id'];
export type StationData = {
  owner: string;
  saved: StationId[];
  groups: Record<StationId, DiscoveryItem[]>;
};
export const stationPath = '/api/listen/stations';
export const duration = (channel: Channel) =>
  channel.id === 'podcasts' ? '20–60 min' : channel.minutes + ' min';
export function featuredId(hour: number): StationId {
  if (hour < 5 || hour >= 22) return 'research';
  if (hour < 12) return 'morning';
  if (hour < 17) return 'breaking';
  return 'evening';
}
export function stationSession(
  channel: Channel,
  data: StationData,
  rate: number,
  now: number,
): Station | undefined {
  if (channel.id === 'podcasts') return;
  const pool = data.groups[channel.id].filter((i) => i.kind === 'article');
  const minutes = channel.minutes;
  const plan = slots(pool, minutes * 60, 'article', rate, minutes);
  if (!plan.length) return;
  return {
    channelId: channel.id,
    owner: data.owner,
    mode: channel.title,
    items: plan.map((slot) => slot.item),
    index: 0,
    format: 'article',
    budget: { end: now + minutes * 60000, minutes, pool, seconds: plan.map((slot) => slot.seconds) },
    remember: () => {},
  };
}
