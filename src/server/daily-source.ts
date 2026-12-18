import type { DiscoveryItem } from '@/lib/listen-discovery';
import { fetchArticle } from './listen-article';

const words = (value: string) => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

// A discovery link can identify a whole edition. Select by story identity,
// never by which paragraphs would pass screening.
export async function dailySource(item: DiscoveryItem) {
  const url = new URL(item.url);
  const title = words(item.title);
  const tech = url.hostname === 'techcrunch.com';
  if (tech && /^\/\d{4}\/\d\d\/?$/.test(url.pathname)) {
    const date = item.publishedAt?.slice(0, 10);
    if (!/^\d{4}-\d\d-\d\d$/.test(date) || !title.length ||
        !url.pathname.startsWith('/' + date.slice(0, 7).replace('-', '/'))) return null;
    // Verify this candidate against the publisher's actual title below.
    url.pathname = '/' + date.replaceAll('-', '/') + '/' + title.join('-') + '/';
    url.search = '';
  }
  const article = await fetchArticle(url.href);
  if (tech) {
    const actual = words(article.title.replace(/\s*\|\s*TechCrunch\s*$/i, ''));
    if (!title.length || actual.join(' ') !== title.join(' ')) return null;
    // Use the three-paragraph news lead, excluding author bios and related links.
    const lead = article.text.split('\nTopics\n')[0].split('\n').filter(Boolean).slice(0, 3);
    return { ...article, text: lead.join('\n') };
  }
  if (url.hostname === 'link.cnbc.com' && url.pathname.startsWith('/public/')) {
    const terms = [...new Set(title.filter(w => w.length >= 4))];
    if (terms.length < 3) return null;
    const lines = article.text.split('\n');
    const score = (line: string) => {
      const tokens = new Set(words(line));
      return terms.filter(term => tokens.has(term)).length;
    };
    const scores = lines.map(score);
    const best = Math.max(...scores);
    if (best < Math.max(3, terms.length * 0.6)) return null;
    const start = scores.indexOf(best);
    let end = start + 1;
    while (end < start + 4 && scores[end] && lines[end].length > 60) end++;
    return { ...article, title: item.title, text: lines.slice(start, end).join('\n') };
  }
  return article;
}
