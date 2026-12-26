import { File, Paths } from 'expo-file-system';

import { ApiError, createApiClient, messages } from '../api/client';
import { downloadAudio } from './audioDownload';

/** A file system that records what each file holds, how it was written and what was moved. */
jest.mock('expo-file-system', () => {
  const files = new Map<string, number[]>();
  const writes: number[] = [];
  class MockFile {
    uri: string;
    constructor(...parts: (string | { uri: string })[]) {
      this.uri = parts.map((part) => (typeof part === 'string' ? part : part.uri)).join('/');
    }
    get exists() { return files.has(this.uri); }
    create() { files.set(this.uri, []); }
    delete() { files.delete(this.uri); }
    open() {
      return {
        writeBytes: (bytes: Uint8Array) => { writes.push(bytes.length); files.get(this.uri)?.push(...bytes); },
        close: () => {},
      };
    }
    async move(to: { uri: string }) {
      files.set(to.uri, files.get(this.uri) ?? []);
      files.delete(this.uri);
      this.uri = to.uri;
    }
  }
  return { File: MockFile, FileMode: { WriteOnly: 'w' }, Paths: { cache: { uri: 'cache' }, document: { uri: 'document' } }, __files: files, __writes: writes };
});

const { __files: files, __writes: writes } = jest.requireMock('expo-file-system') as { __files: Map<string, number[]>; __writes: number[] };

let mockApi: ReturnType<typeof createApiClient>;
jest.mock('../api', () => ({ getApi: () => mockApi }));

type Reply = { status?: number; type?: string; parts?: (number[] | Error)[]; hang?: boolean };
const onSignedOut = jest.fn();
let init: { headers: Record<string, string>; credentials: string; signal: AbortSignal };

function serve({ status = 200, type = 'audio/mpeg', parts = [], hang = false }: Reply) {
  const streamingFetch = jest.fn(async (_url: string, options: typeof init) => {
    init = options;
    const queue = [...parts];
    return {
      status,
      type: 'default',
      redirected: false,
      url: '',
      headers: { get: (name: string) => (name === 'content-type' ? type : null) },
      body: {
        getReader: () => ({
          read: () => {
            const next = queue.shift();
            if (next instanceof Error) return Promise.reject(next);
            if (next) return Promise.resolve({ done: false, value: new Uint8Array(next) });
            if (!hang) return Promise.resolve({ done: true, value: undefined });
            return new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => reject(new Error('aborted'))));
          },
        }),
      },
    } as unknown as Response;
  });
  mockApi = createApiClient({ baseUrl: 'https://api.example.com', streamingFetch, onSignedOut });
  return streamingFetch;
}

const target = () => new File(Paths.document, 'episode.mp3');

beforeEach(() => {
  files.clear();
  writes.length = 0;
  onSignedOut.mockClear();
});

it('writes each piece as it arrives, with the session, and leaves only the finished file', async () => {
  const fetch = serve({ parts: [[1, 2], [3], [4, 5, 6]] });
  await expect(downloadAudio('/api/listen?audio=e1', target())).resolves.toBe(true);
  expect(fetch.mock.calls[0][0]).toBe('https://api.example.com/api/listen?audio=e1');
  expect(init.credentials).toBe('include');
  expect(init.headers.Accept).toBe('audio/mpeg');
  expect(writes).toEqual([2, 1, 3]);
  expect([...files]).toEqual([['document/episode.mp3', [1, 2, 3, 4, 5, 6]]]);
});

it('deletes a partial file when the connection drops, and says so as every request does', async () => {
  serve({ parts: [[1, 2], new Error('reset')] });
  await expect(downloadAudio('/api/listen?audio=e1', target())).rejects.toMatchObject({ code: 'NETWORK', message: messages.network });
  expect(files.size).toBe(0);
});

it('stops and cleans up when cancelled part-way', async () => {
  serve({ parts: [[1, 2]], hang: true });
  const gone = new AbortController();
  const saving = downloadAudio('/api/listen/daily?story=1', target(), { accept: 'audio/wav', type: 'audio/', signal: gone.signal });
  await new Promise((resolve) => setImmediate(resolve));
  expect(writes).toEqual([2]);
  gone.abort();
  await expect(saving).rejects.toBeInstanceOf(ApiError);
  expect(init.signal.aborted).toBe(true);
  expect(files.size).toBe(0);
});

it('gives up after the time limit', async () => {
  jest.useFakeTimers();
  serve({ parts: [[1]], hang: true });
  const saving = expect(downloadAudio('/api/listen?audio=e1', target())).rejects.toMatchObject({ code: 'NETWORK' });
  await jest.advanceTimersByTimeAsync(60_000);
  await saving;
  jest.useRealTimers();
  expect(files.size).toBe(0);
});

it('saves nothing when there is no such audio or the body is not audio', async () => {
  serve({ status: 404, type: 'application/json' });
  await expect(downloadAudio('/api/listen?audio=e1', target())).resolves.toBe(false);
  serve({ type: 'text/html', parts: [[60]] });
  await expect(downloadAudio('/api/listen?audio=e1', target())).resolves.toBe(false);
  expect(files.size).toBe(0);
});

it('signs out on a 401 and keeps the usual message for other refusals', async () => {
  serve({ status: 401 });
  await expect(downloadAudio('/api/listen?audio=e1', target())).rejects.toMatchObject({ code: 'SIGNED_OUT' });
  expect(onSignedOut).toHaveBeenCalledTimes(1);
  serve({ status: 409 });
  await expect(downloadAudio('/api/listen?audio=e1', target())).rejects.toMatchObject({ status: 409, message: messages.response(409) });
});
