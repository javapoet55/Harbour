import type { DiscoveryItem } from './listen-discovery';

// The model can select a subject, never a URL, markup or CSS.
export const subjects = [
  'soccer','basketball','cricket','baseball','gridiron','tennis','racing','cycling','trophy',
  'ai','chip','phone','security','software','space','research','climate','energy','travel',
  'medicine','fitness','school','markets','bank','company','team','startup','world','law','news',
] as const;
export type Subject = typeof subjects[number];

const rules: [RegExp, Subject][] = [
  [/\b(cricket|wickets?|innings|ashes|batsman|t20|ipl|test match|test series|(?:first|second|third|fourth|fifth) test)\b/i,'cricket'],
  [/\b(nba|wnba|basketball|nuggets|clippers|lakers|celtics|three.pointer|dunk)\b/i,'basketball'],
  [/\b(nfl|cfp|qb|quarterback|touchdowns?|super bowl|college football)\b/i,'gridiron'],
  [/\b(mlb|baseball|home runs?|pitcher|yankees|dodgers)\b/i,'baseball'],
  [/\b(soccer|fifa|uefa|premier league|champions league|arsenal|la liga|fútbol|फुटबॉल|world cup)\b/i,'soccer'],
  [/\b(tennis|wimbledon|atp|wta)\b/i,'tennis'],
  [/\b(f1|formula one|nascar|grand prix)\b/i,'racing'],
  [/\b(cycling|tour de france)\b/i,'cycling'],
  [/\b(chips?|semiconductors?|gpu|nvidia)\b/i,'chip'],
  [/\b(ai|openai|claude|chatgpt|gemini|llms?)\b/i,'ai'],
  [/\b(cyber\w*|breach|ransomware|malware)\b/i,'security'],
  [/\b(iphone|smartphones?|android)\b/i,'phone'],
  [/\b(github|coding|software|developers?)\b/i,'software'],
  [/\b(nasa|moon|orbit|satellites?|space|mars)\b/i,'space'],
  [/\b(climate|warming|emissions|weather)\b/i,'climate'],
  [/\b(oil|energy|solar|electricity|gas)\b/i,'energy'],
  [/\b(airlines?|flights?|travel|tourism)\b/i,'travel'],
  [/\b(health|medicine|cancer|vaccines?|hospitals?)\b/i,'medicine'],
  [/\b(fitness|exercise|workouts?|marathon)\b/i,'fitness'],
  [/\b(college sports|olympics|athletics)\b/i,'trophy'],
  [/\b(university|students?|schools?|college)\b/i,'school'],
  [/\b(stocks?|shares|earnings|nasdaq|ipo|bitcoin)\b/i,'markets'],
  [/\b(banks?|fed|interest rates?)\b/i,'bank'],
  [/\b(ceo|leadership|hiring|layoffs)\b/i,'team'],
  [/\b(startups?|founders?)\b/i,'startup'],
  [/\b(court|legal|lawsuit)\b/i,'law'],
];
const defaults = new Map<string, Subject>([
  ['sports','trophy'],['ai','ai'],['india','bank'],['world','world'],['tech','chip'],
  ['health','medicine'],['business','company'],['markets','markets'],['leadership','team'],
  ['startups','startup'],['education','school'],['science','research'],
]);

export function pickSubject(item: Pick<DiscoveryItem,'title'|'category'|'subject'>): Subject {
  if (item.subject && subjects.includes(item.subject)) return item.subject;
  return rules.find(([pattern])=>pattern.test(item.title))?.[1] ?? defaults.get(item.category) ?? 'news';
}
