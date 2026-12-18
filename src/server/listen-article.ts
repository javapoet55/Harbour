import { lookup } from 'node:dns/promises';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIPv4, isIP } from 'node:net';

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_TEXT = 60_000;
const MAX_REDIRECTS = 3;
export class ArticleError extends Error {}
export type Article = { url: string; title: string; text: string };

export function articleUrl(value: string): URL {
  let url: URL;
  try { url = new URL(value.trim()); } catch { throw new ArticleError('Enter a valid public webpage URL beginning with https:// or http://.'); }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (value.length > 2048 || !['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      url.port || !host.includes('.') || isIP(host) || /\.(?:local|localhost|internal|test|invalid|onion)$/.test(host))
    throw new ArticleError('Use a public HTTP or HTTPS webpage address without credentials or custom ports.');
  url.hash = '';
  return url;
}

// Only publicly routable IPv4 destinations are supported. DNS is resolved once per
// hop, and the socket connects to that exact address, never a second DNS lookup.
export function publicIPv4(address: string): boolean {
  if (!isIPv4(address)) return false;
  const [a,b,c] = address.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113));
}

type Download = { status: number; location?: string; type?: string; body?: string };
type ArticleDeps = {
  resolve: (host: string) => Promise<string[]>;
  download: (url: URL, address: string, signal: AbortSignal, form?: string) => Promise<Download>;
};
function bounded<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(new ArticleError('The webpage took too long to respond.'));
    if (signal.aborted) { void promise.catch(() => {}); abort(); return; }
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
const defaultDeps: ArticleDeps = {
  resolve: async host => (await lookup(host, { family: 4, all: true })).map(x => x.address),
  download: (url, address, signal, form) => new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send({
      protocol: url.protocol, hostname: address, port: url.protocol === 'https:' ? 443 : 80,
      servername: url.hostname, path: url.pathname + url.search, method: form ? 'POST' : 'GET', agent: false,
      signal, maxHeaderSize: 16384,
      headers: { Host: url.host, Accept: form ? 'application/json' : 'text/html, application/xhtml+xml, text/plain',
        ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) } : {}), 'Accept-Encoding': 'identity', 'User-Agent': 'NexDoListen/1.0' },
    }, response => {
      const status = response.statusCode ?? 0;
      if ([301,302,303,307,308].includes(status)) {
        resolve({status, location: response.headers.location}); response.destroy(); return;
      }
      if (status < 200 || status >= 300) { resolve({status}); response.destroy(); return; }
      const type = (response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if ((form ? type !== 'application/json' : !['text/html','application/xhtml+xml','text/plain'].includes(type)) ||
          (response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity')) {
        response.destroy(); reject(new ArticleError('This address is not a readable webpage. Upload PDFs using the PDF option.')); return;
      }
      if (Number(response.headers['content-length']) > MAX_BYTES) {
        response.destroy(); reject(new ArticleError('This webpage is too large to import.')); return;
      }
      let size = 0;
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > MAX_BYTES) { reject(new ArticleError('This webpage is too large to import.')); response.destroy(); }
        else chunks.push(chunk);
      });
      response.on('error', reject);
      response.on('aborted', () => reject(new ArticleError('The webpage download was interrupted.')));
      response.on('end', () => resolve({status, type, body: Buffer.concat(chunks).toString('utf8')}));
    });
    req.on('error', reject);
    req.end(form);
  }),
};
const named: Record<string,string> = {amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ',mdash:'—',ndash:'–',rsquo:'’',lsquo:'‘',ldquo:'“',rdquo:'”',hellip:'…',copy:'©'};
function decode(text: string) {
  return text.replace(/&(#(?:x[\da-f]+|\d+)|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] !== '#') return named[entity.toLowerCase()] ?? match;
    const n = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2),16) : Number(entity.slice(1));
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : ' ';
  });
}
function clean(html: string) {
  return decode(html.replace(/<!--[\s\S]*?-->/g,' ').replace(/<(script|style|noscript|svg|template|iframe|nav|footer|header|aside|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,' ')
    .replace(/<\/?(?:p|div|h[1-6]|li|br|section|article|blockquote|tr)\b[^>]*>/gi,'\n')
    .replace(/<[^>]*>/g,' ')).replace(/[^\S\r\n]+/g,' ').replace(/\s*\n\s*/g,'\n').trim();
}
export function extractArticle(html: string, type: string, url: URL, fromNews = false): Article {
  const title = type === 'text/plain' ? url.hostname :
    (clean(html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? '') || url.hostname);
  const body = html.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i)?.[1] ?? html;
  const article = body.match(/<article\b[^>]*>([\s\S]*?)<\/article\s*>/i)?.[1] ??
    body.match(/<main\b[^>]*>([\s\S]*?)<\/main\s*>/i)?.[1];
  let text = type === 'text/plain' ? html.trim() : clean(article ?? body);
  if (fromNews && type !== 'text/plain') {
    // A publisher can return a successful login, consent or challenge page.
    // Never use its navigation, scripts or metadata as a substitute for prose.
    if (/^(?:just a moment|access denied|sign in|please verify|are you a robot|subscribe to|robot check|enable javascript)/i.test(title))
      throw new ArticleError('Publisher requires access.');
    const visible = (article ?? body).replace(/<(script|style|noscript|template|nav|footer|header|aside|form)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ');
    const paragraphs = Array.from(visible.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p\s*>/gi), m => clean(m[1]))
      .filter(line => line.length >= 40 && !/^(?:sign in|subscribe|enable javascript|accept all cookies|advertisement|skip navigation)\b/i.test(line));
    text = paragraphs.join('\n');
  }
  if (text.length < 180) throw new ArticleError('Not enough readable article text. The page may require login or JavaScript.');
  return { url: url.href, title: title.slice(0, 150), text: text.slice(0, MAX_TEXT) };
}
const googleHost = 'news.google.com';
const googleRpc = 'https://news.google.com/_/DotsSplashUi/data/batchexecute?rpcids=Fbv4je';

async function downloadPublic(url: URL, deps: ArticleDeps, signal: AbortSignal, form?: string) {
  const addresses = await bounded(deps.resolve(url.hostname), signal);
  if (!addresses.length || addresses.some(a => !publicIPv4(a))) throw new ArticleError('This webpage address is not publicly reachable.');
  return bounded(deps.download(url, addresses[0], signal, form), signal);
}

// Google News article URLs serve a JavaScript navigation page. Resolve the
// specific signed story before extracting text. Never narrate the wrapper.
async function publisherUrl(original: URL, deps: ArticleDeps, signal: AbortSignal): Promise<URL> {
  const failure = new ArticleError('Google News could not open the publisher’s article.');
  const id = original.pathname.match(/^\/(?:rss\/articles|articles|read)\/([\w-]{8,1600})\/?$/)?.[1];
  if (!id || original.protocol !== 'https:') throw failure;
  const wrapper = new URL('https://news.google.com/rss/articles/' + id + '?oc=5&hl=en-US&gl=US&ceid=US:en');
  const page = await downloadPublic(wrapper, deps, signal);
  if (page.status === 200 && page.body) {
    const tag = page.body.match(/<[^<>]*\bdata-n-a-id="[^"]+"[^<>]*>/g)
      ?.find(element => element.includes('data-n-a-id="' + id + '"'));
    const signature = tag?.match(/\bdata-n-a-sg="([\w-]{1,512})"/)?.[1];
    const timestamp = tag?.match(/\bdata-n-a-ts="(\d{1,12})"/)?.[1];
    if (!signature || !timestamp) throw failure;
    const locale = [['en-US', 'US', [], null, null, 1, 1, 'US:en'], 'en-US', 'US', 1, [2, 3, 4, 8]];
    const request = JSON.stringify(['garturlreq', locale, id, Number(timestamp), signature]);
    const form = new URLSearchParams({ 'f.req': JSON.stringify([[['Fbv4je', request, null, 'generic']]]) });
    const reply = await downloadPublic(new URL(googleRpc), deps, signal, form.toString());
    if (reply.status !== 200 || !reply.body) throw failure;
    // Skip the anti-XSSI prefix and any byte-count lines. Accept only the
    // matching RPC result, never an arbitrary link in HTML or metadata.
    for (const line of reply.body.split('\n')) {
      if (!line.startsWith('[[')) continue;
      const batch = JSON.parse(line);
      if (!Array.isArray(batch)) throw failure;
      for (const entry of batch) {
        if (entry?.[0] !== 'wrb.fr' || entry[1] !== 'Fbv4je' || typeof entry[2] !== 'string') continue;
        const result = JSON.parse(entry[2]);
        if (result?.[0] === 'garturlres' && typeof result[1] === 'string') return articleUrl(result[1]);
      }
    }
  }
  if ([301,302,303,307,308].includes(page.status) && page.location) return articleUrl(new URL(page.location, wrapper).href);
  throw failure;
}

export async function fetchArticle(value: string, deps: ArticleDeps = defaultDeps, publisher?: string): Promise<Article> {
  const original = articleUrl(value);
  let url = original;
  const signal = AbortSignal.timeout(12_000);
  try {
    if (original.hostname === googleHost) url = await publisherUrl(original, deps, signal);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (url.hostname.replace(/\.$/, '') === googleHost || url.hostname === 'consent.google.com') throw new ArticleError('Google News did not return a publisher link.');
      if (original.hostname === googleHost && publisher && url.hostname !== publisher && !url.hostname.endsWith('.' + publisher))
        throw new ArticleError('Google News returned a different publisher.');
      const result = await downloadPublic(url, deps, signal);
      if ([301,302,303,307,308].includes(result.status)) {
        if (!result.location || hop === MAX_REDIRECTS) throw new ArticleError('The webpage redirected too many times.');
        url = articleUrl(new URL(result.location, url).href);
        continue;
      }
      if (result.status < 200 || result.status >= 300 || !result.body || !result.type)
        throw new ArticleError('The webpage could not be opened. Try a public article without a sign-in or paywall.');
      return {...extractArticle(result.body,result.type,url,original.hostname === googleHost),url:original.href};
    }
    throw new ArticleError('The webpage redirected too many times.');
  } catch (error) {
    if (error instanceof ArticleError) throw error;
    throw new ArticleError('Could not retrieve this public webpage. Check the address or try another article.');
  }
}
