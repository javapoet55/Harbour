import { runInNewContext } from 'node:vm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const live = {
  id: 'iEpJwprxDdk',
  snippet: { channelId: 'UCIALMKvObZNtJ6AmdCLP7Lg', title: 'Bloomberg Business News Live', liveBroadcastContent: 'live' },
  status: { privacyStatus: 'public', embeddable: true },
};

const api = vi.fn();
beforeEach(() => {
  vi.resetModules();
  vi.stubEnv('YOUTUBE_API_KEY', 'server-only');
  vi.stubGlobal('fetch', api.mockReset());
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it('coalesces viewer requests and returns the official player without credentials or autoplay', async () => {
  api.mockResolvedValueOnce(Response.json({ items: [live] }));
  const { GET } = await import('@/app/api/listen/bloomberg/route');
  const [first, second] = await Promise.all([GET(), GET()]);
  expect(api).toHaveBeenCalledTimes(1);
  expect(api.mock.calls[0][0].pathname).toBe('/youtube/v3/videos');
  const html = await first.text();
  expect(html).toContain('https://www.youtube.com/iframe_api');
  expect(html).toContain("videoId: 'iEpJwprxDdk'");
  expect(html).toContain('autoplay: 0');
  expect(html).not.toContain('server-only');
  expect(first.headers.get('content-security-policy')).toContain('frame-src https://www.youtube.com');
  expect(second.headers.get('content-security-policy')).not.toEqual(first.headers.get('content-security-policy'));
});

it.each([
  { snippet: { ...live.snippet, channelId: 'other' } },
  { snippet: { ...live.snippet, liveBroadcastContent: 'none' } },
  { status: { ...live.status, embeddable: false } },
  { status: { ...live.status, privacyStatus: 'private' } },
  { id: '</script>' },
])('rejects invalid broadcasts %j', async change => {
  api.mockResolvedValueOnce(Response.json({ items: [{ ...live, ...change }] }))
    .mockResolvedValueOnce(Response.json({ items: [] }));
  const { bloombergLive } = await import('./bloomberg-live');
  expect(await bloombergLive()).toBeNull();
});

it('rechecks a replacement from the official channel before returning it', async () => {
  const videoId = '0123456789A';
  api.mockResolvedValueOnce(Response.json({ items: [] }))
    .mockResolvedValueOnce(Response.json({ items: [{ id: { videoId } }] }))
    .mockResolvedValueOnce(Response.json({ items: [{ ...live, id: videoId }] }));
  const { bloombergLive } = await import('./bloomberg-live');
  expect(await bloombergLive()).toBe(videoId);
  expect(api.mock.calls[1][0].searchParams.get('channelId')).toBe(live.snippet.channelId);
});

it('keeps a usable fallback without a configured key', async () => {
  vi.stubEnv('YOUTUBE_API_KEY', '');
  const { GET } = await import('@/app/api/listen/bloomberg/route');
  const html = await (await GET()).text();
  expect(html).toContain('Try YouTube');
  expect(html).not.toContain('iframe_api');
  expect(api).not.toHaveBeenCalled();
});

it('mounts the official player with app identity and recovers from embedding errors', async () => {
  api.mockResolvedValueOnce(Response.json({ items: [live] }));
  const { GET } = await import('@/app/api/listen/bloomberg/route');
  const html = await (await GET()).text();
  const script = html.match(/<script nonce="[^"]+">([\s\S]*?)<\/script>/)?.[1];
  const status = { hidden: false, textContent: '' };
  const host = { remove: vi.fn() };
  const window = { onYouTubeIframeAPIReady: () => {} };
  const mount = vi.fn();
  const interval = vi.fn();
  const doc = { title: "" };
  runInNewContext(script!, {
    window, URL, clearInterval: vi.fn(), setInterval: interval, clearTimeout: vi.fn(), setTimeout: vi.fn(),
    document: Object.assign(doc, {
      baseURI: 'https://com.pinslots.nexdo/',
      getElementById: (id: string) => id === 'status' ? status : host,
      createElement: () => host, body: { appendChild: vi.fn() },
    }),
    YT: { PlayerState: { PLAYING: 1, ENDED: 0 }, Player: function (element: unknown, options: unknown) { mount(element, options); } },
  });
  window.onYouTubeIframeAPIReady();
  const options = mount.mock.calls[0][1];
  expect(options.playerVars).toMatchObject({ origin: 'https://com.pinslots.nexdo', autoplay: 0, controls: 1, fs: 1 });
  expect(status.hidden).toBe(true);
  const clock = vi.fn().mockReturnValueOnce(10).mockReturnValueOnce(10).mockReturnValueOnce(13);
  options.events.onStateChange({ data: 1, target: { getCurrentTime: clock } });
  interval.mock.calls[0][0]();
  expect(doc.title).not.toBe('Bloomberg Live playing');
  interval.mock.calls[0][0]();
  expect(doc.title).toBe('Bloomberg Live playing');
  options.events.onError({ data: 101 });
  expect(doc.title).toBe('Bloomberg Live unavailable');
  expect(host.remove).toHaveBeenCalled();
  expect(status.hidden).toBe(false);
  expect(status.textContent).toContain('Try YouTube');
});
