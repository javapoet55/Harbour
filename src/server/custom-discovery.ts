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
export function customTopic(userId: string, interest: string): SearchTopic {
  if (!isCustom(interest) || !validInterest(interest)) throw Error('Invalid custom interest');
  const label = labelOf(interest);
  return { id: ownerPrefix(userId) + hash(label.toLowerCase()), label, domains };
}
