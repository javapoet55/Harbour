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
  download: (url: URL, address: string, signal: AbortSignal) => Promise<Download>;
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
  download: (url, address, signal) => new Promise((resolve, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send({
      protocol: url.protocol, hostname: address, port: url.protocol === 'https:' ? 443 : 80,
      servername: url.hostname, path: url.pathname + url.search, method: 'GET', agent: false,
      signal, maxHeaderSize: 16384,
      headers: { Host: url.host, Accept: 'text/html, application/xhtml+xml, text/plain', 'Accept-Encoding': 'identity', 'User-Agent': 'NexDoListen/1.0' },
    }, response => {
      const status = response.statusCode ?? 0;
      if ([301,302,303,307,308].includes(status)) {
        resolve({status, location: response.headers.location}); response.destroy(); return;
      }
      if (status < 200 || status >= 300) { resolve({status}); response.destroy(); return; }
      const type = (response.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
      if (!['text/html','application/xhtml+xml','text/plain'].includes(type) ||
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
    req.end();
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
export function extractArticle(html: string, type: string, url: URL): Article {
  const title = type === 'text/plain' ? url.hostname :
    (clean(html.match(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i)?.[1] ?? '') || url.hostname);
  const body = html.match(/<body\b[^>]*>([\s\S]*?)<\/body\s*>/i)?.[1] ?? html;
  const article = body.match(/<article\b[^>]*>([\s\S]*?)<\/article\s*>/i)?.[1] ??
    body.match(/<main\b[^>]*>([\s\S]*?)<\/main\s*>/i)?.[1];
  const text = type === 'text/plain' ? html.trim() : clean(article ?? body);
  if (text.length < 180) throw new ArticleError('Not enough readable article text. The page may require login or JavaScript.');
  return { url: url.href, title: title.slice(0, 150), text: text.slice(0, MAX_TEXT) };
}
export async function fetchArticle(value: string, deps: ArticleDeps = defaultDeps): Promise<Article> {
  const original = articleUrl(value);
  let url = original;
  const signal = AbortSignal.timeout(12_000);
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const addresses = await bounded(deps.resolve(url.hostname), signal);
      if (!addresses.length || addresses.some(a => !publicIPv4(a))) throw new ArticleError('This webpage address is not publicly reachable.');
      const result = await bounded(deps.download(url, addresses[0], signal), signal);
      if ([301,302,303,307,308].includes(result.status)) {
        if (!result.location || hop === MAX_REDIRECTS) throw new ArticleError('The webpage redirected too many times.');
        url = articleUrl(new URL(result.location, url).href);
        continue;
      }
      if (result.status < 200 || result.status >= 300 || !result.body || !result.type)
        throw new ArticleError('The webpage could not be opened. Try a public article without a sign-in or paywall.');
      return {...extractArticle(result.body,result.type,url),url:original.href};
    }
    throw new ArticleError('The webpage redirected too many times.');
  } catch (error) {
    if (error instanceof ArticleError) throw error;
    throw new ArticleError('Could not retrieve this public webpage. Check the address or try another article.');
  }
}
