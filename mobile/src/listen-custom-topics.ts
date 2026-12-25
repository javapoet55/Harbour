import type { InterestSources } from './listen-discovery';
export const customLimit = 5;
export const isCustom = (id: string) => id.startsWith('custom:');
export const topicLabel = (id: string) => id.slice(7);
export const normalized = (value: string) => value.normalize('NFKC').trim().replace(/\s+/gu, ' ');
export function newCustomTopic(value: string, existing: string[], builtIn: readonly {id: string; label: string}[]) {
  const name = normalized(value), key = name.toLowerCase();
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N} &+.#’'()-]{1,59}$/u.test(name) ||
      !/\p{L}/u.test(name) || /https?|www\.|\.[a-z]{2,}\b/i.test(name))
    throw Error('Enter a topic of 2–60 characters, without links.');
  if (builtIn.some(t => t.id.toLowerCase() === key || t.label.toLowerCase() === key))
    throw Error('Choose this topic from the built-in list.');
  if (existing.some(id => isCustom(id) && topicLabel(id).toLowerCase() === key))
    throw Error('You already added this topic.');
  if (existing.filter(isCustom).length >= customLimit) throw Error('Choose up to five custom interests.');
  return 'custom:' + name;
}
export function sourceList(value: string) {
  const values = value.split(/[,\n]+/).map(v => v.trim()).filter(Boolean);
  const rows = [...new Map(values.map(v => [v.toLowerCase(), v])).values()];
  if (rows.length > 10) throw Error('Use up to ten websites or keywords per topic.');
  return rows;
}
export function preferenceRequest(interests: string[], language: string, sources: InterestSources[]) {
  if (!interests.length) throw Error('Choose at least one topic.');
  if (interests.filter(isCustom).length > customLimit) throw Error('Choose up to five custom interests.');
  return { action: 'interestSettings', customEditor: true, interests, language,
    interestSources: sources.filter(r => interests.includes(r.id) && (r.urls.length || r.keywords.length)) };
}
export function suggestionRequest(id: string, field: 'websites' | 'keywords') {
  return { action: 'suggest', name: topicLabel(id), field };
}
