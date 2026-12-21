import { blockedInput } from './prompt-policy';
import { topics } from './listen-discovery';

export const customLimit = 5;
export const prefix = 'custom:';
export const isCustom = (id: string) => id.startsWith(prefix);
export const labelOf = (id: string) => id.slice(prefix.length);
export const normalizeLabel = (value: string) => value.normalize('NFKC').trim().replace(/\s+/gu, ' ');
export function interestError(value: string, existing: string[]) {
  const label = normalizeLabel(value);
  const key = label.toLowerCase();
  if (
    !/^[\p{L}\p{N}][\p{L}\p{M}\p{N} &+.#’'()-]{1,59}$/u.test(label) ||
    !/\p{L}/u.test(label) ||
    /https?|www\.|\.[a-z]{2,}\b/i.test(label)
  )
    return 'Enter a topic of 2–60 characters, without links.';
  if (blockedInput(label)) return 'This topic is unavailable for AI search.';
  if (topics.some((t) => t.label.toLowerCase() === key || t.id === key))
    return 'Choose this topic from the built-in list.';
  if (existing.some((id) => isCustom(id) && labelOf(id).toLowerCase() === key))
    return 'You already added this topic.';
  if (existing.filter(isCustom).length >= customLimit) return 'Remove a custom topic before adding another.';
  return '';
}
export function validInterest(id: string) {
  return (
    topics.some((t) => t.id === id) ||
    (isCustom(id) && labelOf(id) === normalizeLabel(labelOf(id)) && !interestError(labelOf(id), []))
  );
}

export const defaultInterests = ['ai', 'business', 'tech'];

// Keep the order and custom topics of existing accounts, including older app submissions.
export function withoutRetiredTopic(value: unknown) {
  return Array.isArray(value) ? value.filter(id => id !== 'india') : value;
}

export function followedInterests(raw?: string) {
  const ids: string[] = raw ? JSON.parse(raw).filter(validInterest) : [];
  return ids.length ? ids : [...defaultInterests];
}
