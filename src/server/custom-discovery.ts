import { createHash } from 'node:crypto';
import { isCustom, labelOf, validInterest } from '@/lib/custom-interests';
import { topics } from '@/lib/listen-discovery';

export type SearchTopic = { id: string; label: string; domains: readonly string[] };
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
export const ownerPrefix = (userId: string) => 'custom:' + hash(userId) + ':';
// Interleave trusted publishers so the search allowlist covers every subject.
const domains = [
  ...new Set(Array.from({ length: 24 }, (_, i) => topics.flatMap((t) => t.domains.slice(i, i + 1))).flat()),
].slice(0, 100);
// Only curated, non-personal labels can share a search. Never merge arbitrary
// user phrases by similarity or expose another account's private topic key.
export const publicLabels = [
  'AI agents','Voice AI','AI receptionists','Robotics','Machine learning','Generative AI',
  'Semiconductors','Cloud computing','Cybersecurity','Open source','Electric vehicles',
  'Solar energy','Space exploration','Quantum computing','Small business','Real estate',
  'Cricket','Basketball','Soccer','Tennis','Baseball','Formula 1','Travel','Photography',
];
const aliases = new Map([['artificial intelligence agents','AI agents'],['agentic ai','AI agents'],
  ['voice artificial intelligence','Voice AI'],['f1 racing','Formula 1']]);
export function customTopic(userId: string, interest: string): SearchTopic {
  if (!isCustom(interest) || !validInterest(interest)) throw Error('Invalid custom interest');
  const label = labelOf(interest);
  const common=aliases.get(label.toLowerCase()) ?? publicLabels.find(v=>v.toLowerCase()===label.toLowerCase());
  if(common) return {id:'custom:public:'+hash(common),label:common,domains};
  return { id: ownerPrefix(userId) + hash(label.toLowerCase()), label, domains };
}
