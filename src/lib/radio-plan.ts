import { topics, type DiscoveryData, type DiscoveryItem } from './listen-discovery';
import { headline, lineup, type Format } from './listen-radio';

export const lengths = [2, 5, 10, 15, 30, 45, 60];
export const descriptions = [
  'Essential headlines',
  'Key developments',
  'Daily briefing',
  'News and analysis',
  'Detailed radio',
  'Commute edition',
  'Deep learning',
];
export const editionName = (minutes: number) =>
  descriptions[lengths.findIndex((n) => n >= minutes)] ?? 'Custom mix';
export const fields = {
  focus: 'Specific interests',
  role: 'Professional role',
  level: 'Knowledge level',
  sources: 'Preferred sources',
  blocked: 'Blocked publishers',
  avoid: 'Exclude',
  exceptions: 'Allow exceptions for',
  style: 'Explanation style',
  regions: 'Geographic focus',
};
export const fieldKeys = Object.keys(fields) as (keyof typeof fields)[];
export const routines = ['On demand', 'Daily', 'Weekdays', 'Weekends'];
export type Profile = Record<keyof typeof fields, string> & {
  daily?: boolean;
  format?: Format;
  count?: number;
  mode?: 'Everyday' | 'Driving' | 'Workout';
  topics: string[];
  language: string;
  minutes: number;
  limit: number;
  routine: string;
  time: string;
};
export type Lens = Pick<Profile, 'role' | 'level' | 'style' | 'focus'>;
export const profilePath = '/api/listen/profile';
export function initial(d: DiscoveryData): Profile {
  return {
    topics: d.interests,
    language: d.language,
    minutes: 0,
    limit: 0,
    routine: 'On demand',
    time: '07:00',
    focus: '',
    role: '',
    level: '',
    sources: '',
    blocked: '',
    avoid: '',
    exceptions: '',
    style: '',
    regions: '',
  };
}
export const examples = [
  'Every weekday at 7 AM, give me the top five voice AI stories for small businesses. Focus on AI receptionists, booking and retention. Skip fundraising unless it changes competition.',
  'I am a medical student. Cover oncology and immunotherapy at medical school level. Prioritize peer-reviewed studies.',
  'I have 18 minutes before my next meeting. Catch me up on AI today.',
];
export function schedule(p: Profile, now: Date) {
  if (p.routine === 'On demand') return '';
  const weekend = now.getDay() === 0 || now.getDay() === 6;
  const due =
    (p.routine === 'Daily' || (weekend ? p.routine === 'Weekends' : p.routine === 'Weekdays')) &&
    now.toTimeString().slice(0, 5) >= p.time;
  return (due ? 'Ready for your routine · ' : '') + p.routine + ' at ' + p.time + ' local';
}
function clean(s: string) {
  return (
    ' ' +
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
      .trim() +
    ' '
  );
}
function hits(tags: string, s: string) {
  return tags.split(/[,;\n]/).filter((t) => t.trim() && s.includes(clean(t))).length;
}
export function matchesPreference(item:DiscoveryItem,p:Profile){
  const text=clean([item.title,item.publisher,item.storyKey,item.url].join(' '));
  const publisher=clean(item.publisher+' '+item.url.split('/')[2]);
  return !hits(p.blocked,publisher)&&(!hits(p.avoid,text)||!!hits(p.exceptions,text));
}
export function personalized(d: DiscoveryData, p: Profile) {
  // Custom feeds have an account-specific storage ID, but preferences use their public label.
  const feeds = d.feeds.map(feed => feed.category.startsWith('custom:')
    ? { ...feed, items: feed.items.map(item => ({ ...item, category: feed.category })) }
    : feed);
  const pool = lineup(
    { ...d, feeds, interests: [...new Set([...p.topics, ...topics.map((t) => t.id)])], language: p.language },
    150,
  );
  return pool
    .flatMap((item, i) => {
      const text = clean([item.title, item.publisher, item.storyKey, item.url].join(' '));
      const focus = hits(p.focus, text);
      if (!p.topics.includes(item.category) && !focus) return [];
      if (!matchesPreference(item,p)) return [];
      const publisher = clean(item.publisher + ' ' + item.url.split('/')[2]);
      const score = focus * 12 + hits(p.sources, publisher) * 5 + hits(p.regions, text) * 3 - i / 150;
      return [{ item, score, focus }];
    })
    .sort((a, b) => b.score - a.score);
}
export type Slot = { item: DiscoveryItem; seconds: number };
export function slots(
  pool: DiscoveryItem[],
  seconds: number,
  format: Format,
  rate: number,
  minutes: number,
): Slot[] {
  const result: Slot[] = [];
  for (const item of pool) {
    const lead = Math.ceil(((headline(item).split(/\s+/).length + 8) * 60) / 135 / rate) + 2;
    if (seconds < lead) break;
    const target =
      format === 'headline'
        ? lead
        : format === 'brief'
          ? lead + Math.ceil(60 / rate)
          : Math.round(
              (minutes <= 5 ? 60 : minutes <= 10 ? 95 : minutes <= 20 ? 150 : minutes <= 45 ? 300 : 480) / rate,
            );
    if (format !== 'headline' && seconds < lead + 15) break;
    const cost = Math.min(target, seconds);
    result.push({ item, seconds: cost });
    seconds -= cost;
    if (result.length >= 30) break;
  }
  return result;
}
export function excerpt(text: string, seconds: number, rate: number) {
  const max = Math.max(1, Math.floor(((seconds - 2) * 135 * rate) / 60));
  const words = text.trim().split(/\s+/);
  if (words.length <= max) return text;
  const part = words.slice(0, max).join(' ');
  const boundary = Math.max(...['. ', '! ', '? ', '। '].map((stop) => part.lastIndexOf(stop)));
  return boundary > part.length * 0.45 ? part.slice(0, boundary + 1) : part + '…';
}
export function runtime(seconds: number) {
  return Math.floor(seconds / 60) + 'm ' + String(Math.floor(seconds % 60)).padStart(2, '0') + 's';
}

export type Vote = { key: string; category: string; publisher: string; direction: 'more' | 'less' };
export function rankVotes(pool: DiscoveryItem[], votes: Vote[], calendar: string[]) {
  function value(item: DiscoveryItem) {
    const bonus = calendar.includes(item.id) ? 1000 : 0;
    return (
      bonus +
      votes.reduce(
        (sum, v) =>
          sum +
          (v.direction === 'more' ? 1 : -1) *
            (v.key === item.id
              ? 60
              : (v.publisher === item.publisher ? 4 : 0) + (v.category === item.category ? 2 : 0)),
        0,
      )
    );
  }
  return pool
    .map((item, i) => ({ item, score: value(item) - i }))
    .sort((a, b) => b.score - a.score)
    .map((p) => p.item);
}
export function shareCode(p: Profile) {
  return (
    'NEXDO1:' +
    JSON.stringify({
      topics: p.topics,
      focus: p.focus,
      sources: p.sources,
      minutes: p.minutes,
      limit: p.limit,
      language: p.language,
    })
  );
}
export function readCode(code: string, base: Profile) {
  if (!code.trim().startsWith('NEXDO1:')) throw Error('Paste a NexDo station code.');
  const p = JSON.parse(code.trim().slice(7));
  if (
    !Array.isArray(p.topics) ||
    !p.topics.length ||
    p.topics.length > topics.length ||
    !p.topics.every((id: unknown) => topics.some((t) => t.id === id)) ||
    typeof p.focus !== 'string' ||
    typeof p.sources !== 'string' ||
    p.focus.length > 240 ||
    p.sources.length > 240 ||
    !Number.isInteger(p.minutes) ||
    p.minutes < 0 ||
    p.minutes > 60 ||
    !Number.isInteger(p.limit) ||
    p.limit < 0 ||
    p.limit > 30 ||
    !['Any language', 'English', 'Spanish', 'Tamil', 'Hindi'].includes(p.language)
  )
    throw Error('Invalid station code.');
  return {
    ...base,
    topics: p.topics,
    focus: p.focus,
    sources: p.sources,
    minutes: p.minutes,
    limit: p.limit,
    language: p.language,
  };
}
export const endTime = (minutes: number) => Date.now() + minutes * 60000;
