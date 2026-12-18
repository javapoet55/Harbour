import { describe, expect, it, vi } from 'vitest';
import { articleUrl, extractArticle, fetchArticle, publicIPv4 } from './listen-article';

const content = 'A detailed article explaining a useful concept with multiple examples. '.repeat(10);
const page = {status:200,type:'text/html',body:'<title>Science &amp; Technology</title><body><nav>menu</nav><article><script>bad content</script><p>'+content+'</p></article></body>'};
describe('Listen article importer', () => {
  it('accepts only safe public HTTP(S) URL syntax and strips fragments', () => {
    expect(articleUrl('https://example.com/story?q=1#section').href).toBe('https://example.com/story?q=1');
    for (const value of ['file:///etc/passwd','ftp://example.com','http://localhost','http://127.0.0.1','http://2130706433','http://[::1]','http://[::ffff:127.0.0.1]','http://a.local','http://user:secret@example.com','https://example.com:1234'])
      expect(() => articleUrl(value)).toThrow();
  });
  it('rejects private, link-local, carrier, multicast and reserved addresses', () => {
    for (const address of ['0.0.0.0','10.0.0.1','100.64.0.1','127.1.0.1','169.254.169.254','172.16.0.1','192.168.0.1','192.0.2.1','198.18.0.1','198.51.100.1','203.0.113.2','224.0.0.1','255.255.255.255','::1','::ffff:127.0.0.1'])
      expect(publicIPv4(address)).toBe(false);
    expect(publicIPv4('93.184.216.34')).toBe(true);
  });
  it('extracts article text, removes active markup and caps the model input', () => {
    const a = extractArticle(page.body,page.type,new URL('https://example.com'));
    expect(a.title).toBe('Science & Technology');
    expect(a.text).toBe(content.trim());
    expect(extractArticle('x'.repeat(70000),'text/plain',new URL('https://example.com')).text.length).toBe(60000);
    expect(() => extractArticle('<body>Login</body>','text/html',new URL('https://example.com'))).toThrow();
  });
  it('pins each redirect to validated DNS results, saving the original source', async () => {
    const resolve = vi.fn().mockResolvedValueOnce(['93.184.216.34']).mockResolvedValueOnce(['8.8.8.8']);
    const download = vi.fn().mockResolvedValueOnce({status:302,location:'https://news.example.org/story'}).mockResolvedValueOnce(page);
    const result = await fetchArticle('https://example.com/redirect#fragment',{resolve,download});
    expect(result.url).toBe('https://example.com/redirect');
    expect(resolve.mock.calls).toEqual([['example.com'],['news.example.org']]);
    expect(download.mock.calls.map(call=>[call[0].hostname,call[1]])).toEqual([['example.com','93.184.216.34'],['news.example.org','8.8.8.8']]);
  });
  it('rejects DNS mixed private results and redirect attempts before download', async () => {
    const download = vi.fn().mockResolvedValue({status:302,location:'http://metadata.example.org/'});
    await expect(fetchArticle('https://example.com',{resolve:async()=>['93.184.216.34','127.0.0.1'],download})).rejects.toThrow();
    expect(download).not.toHaveBeenCalled();
    await expect(fetchArticle('https://example.com',{resolve:async host=>host==='example.com'?['93.184.216.34']:['169.254.169.254'],download})).rejects.toThrow();
    expect(download).toHaveBeenCalledTimes(1);
  });
  it('fails closed on repeated redirects or inaccessible pages', async () => {
    const resolve = async()=>['93.184.216.34'];
    const download = vi.fn().mockResolvedValue({status:302,location:'/again'});
    await expect(fetchArticle('https://example.com',{resolve,download})).rejects.toThrow('redirected too many');
    expect(download).toHaveBeenCalledTimes(4);
    await expect(fetchArticle('https://example.com',{resolve,download:async()=>({status:403})})).rejects.toThrow('could not be opened');
  });
});

describe('Google News publisher resolution', () => {
  const id = 'CBMi_fake-123';
  const link = 'https://news.google.com/rss/articles/' + id + '?oc=5';
  const wrapper = { status: 200, type: 'text/html', body:
    '<div data-n-a-id="another-id" data-n-a-sg="other" data-n-a-ts="1"></div>' +
    '<div data-n-a-ts="12345" data-n-a-id="' + id + '" data-n-a-sg="signed-token"></div>' + content };
  const resolve = async (host: string) => host === 'news.google.com' ? ['8.8.8.8'] : ['93.184.216.34'];
  const rpc = (url: string) => ({ status: 200, type: 'application/json',
    body: ")]}'\n\n" + JSON.stringify([['wrb.fr', 'Fbv4je', JSON.stringify(['garturlres', url, 1])]]) });

  it('resolves the matching signed story, keeps the saved URL and pins each publisher hop', async () => {
    const download = vi.fn().mockResolvedValueOnce(wrapper)
      .mockResolvedValueOnce(rpc('https://publisher.org/story?x=1&y=2'))
      .mockResolvedValueOnce({status:302, location:'https://www.publisher.org/story'})
      .mockResolvedValueOnce(page);
    const result = await fetchArticle(link, {resolve, download}, 'publisher.org');
    expect(result).toMatchObject({url:link, text:content.trim(), title:'Science & Technology'});
    expect(download.mock.calls.map(([url, address]) => [url.hostname, address])).toEqual([
      ['news.google.com','8.8.8.8'], ['news.google.com','8.8.8.8'],
      ['publisher.org','93.184.216.34'], ['www.publisher.org','93.184.216.34'],
    ]);
    const [preview, lookup, publisher, final] = download.mock.calls;
    expect(lookup[0].pathname).toBe('/_/DotsSplashUi/data/batchexecute');
    const batch = JSON.parse(new URLSearchParams(lookup[3]).get('f.req')!);
    expect(JSON.parse(batch[0][0][1]).slice(-3)).toEqual([id,12345,'signed-token']);
    expect(publisher[0].search).toBe('?x=1&y=2');
    expect([preview[3], publisher[3], final[3]]).toEqual([undefined,undefined,undefined]);
    expect(final[2]).toBe(preview[2]);
  });
  it('never narrates a wrapper, malformed response or login challenge', async () => {
    for (const replies of [
      [page], [wrapper,{status:429}], [wrapper,{status:200,body:'malformed'}],
      [wrapper,rpc(link)], [wrapper,rpc('https://publisher.org/'),{...page,body:'<title>Sign in</title>'+page.body}],
      [wrapper,rpc('https://publisher.org/'),{...page,body:'<script><p>'+content+'</p></script><nav>'+content+'</nav>'}],
    ]) {
      const download = vi.fn(async () => replies.shift()!);
      await expect(fetchArticle(link,{resolve,download})).rejects.toThrow();
      expect(download.mock.calls.length).toBeLessThanOrEqual(3);
    }
  });
  it('does not follow RPC redirects or send signed data to a publisher', async () => {
    const download = vi.fn().mockResolvedValueOnce(wrapper)
      .mockResolvedValueOnce({status:307,location:'https://publisher.org/'});
    await expect(fetchArticle(link,{resolve,download})).rejects.toThrow();
    expect(download).toHaveBeenCalledTimes(2);
  });
  it('checks publisher domain and DNS before following the resolved URL', async () => {
    const download = vi.fn().mockResolvedValueOnce(wrapper).mockResolvedValueOnce(rpc('https://fakepublisher.org/story'));
    await expect(fetchArticle(link,{resolve,download},'publisher.org')).rejects.toThrow('different publisher');
    expect(download).toHaveBeenCalledTimes(2);
    download.mockResolvedValueOnce(wrapper).mockResolvedValueOnce(rpc('https://publisher.org/story'));
    await expect(fetchArticle(link,{download,resolve:async host=>host==='publisher.org'?['127.0.0.1']:resolve(host)})).rejects.toThrow('publicly reachable');
    expect(download).toHaveBeenCalledTimes(4);
  });
});
