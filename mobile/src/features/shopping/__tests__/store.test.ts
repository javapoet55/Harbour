import { ApiError, createApiClient } from '../../../api/client';
import { shoppingApi, shareUrl, type GroceryList, type ShoppingEnvelope, type ShoppingResult } from '../../../api/shopping';
import { listInput } from '../model';
import { createShoppingStore } from '../store';

function list(overrides: Partial<GroceryList> = {}): GroceryList {
  return { id: 'l1', title: 'Weekly', date: '2026-09-25', timeZone: 'UTC', weekly: true, revision: 4, completedAt: null, shareToken: null, items: [], ...overrides };
}

function harness(lists: GroceryList[] = [list()]) {
  const post = jest.fn<Promise<ShoppingResult>, [ShoppingEnvelope]>(async () => ({ list: list() }));
  const snapshot = jest.fn(async () => ({ lists }));
  const photos = jest.fn(async (_listId: string): Promise<ReadonlyMap<string, string>> => new Map());
  const store = createShoppingStore({ lists: snapshot, photos, post, alternatives: jest.fn(), transcriptionSession: jest.fn() });
  return { store, post, snapshot, photos };
}

describe('shoppingApi', () => {
  function client() {
    const calls: { url: string; init: RequestInit }[] = [];
    const api = createApiClient({
      baseUrl: 'https://api.example.com',
      fetch: async (url, init) => {
        calls.push({ url: String(url), init: init ?? {} });
        return new Response(JSON.stringify({ lists: [], value: 'ek', expiresAt: 1, model: 'm', data: '/9j/' }), { status: 200 });
      },
    });
    return { api, calls };
  }

  it('posts the envelope, the image request and the transcription session to the server’s paths', async () => {
    const { api, calls } = client();
    await shoppingApi.post({ operation: 'save', id: 'l1', revision: 4, input: { title: 'x' } }, api);
    await shoppingApi.image({ name: 'Milk', details: '', consent: true }, api);
    await shoppingApi.transcriptionSession(api);
    expect(calls.map((call) => call.url)).toEqual(['https://api.example.com/api/shopping', 'https://api.example.com/api/shopping/image', 'https://api.example.com/api/realtime/transcription-session']);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ operation: 'save', id: 'l1', revision: 4, input: { title: 'x' }, light: 'logos' });
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ name: 'Milk', details: '', consent: true });
    expect(JSON.parse(String(calls[2].init.body))).toEqual({ consent: true, scope: 'shopping' });
  });

  it('builds the view-only link from the API origin', () => {
    expect(shareUrl('abc123', client().api)).toBe('https://api.example.com/shared/shopping/abc123');
  });
});

describe('ShoppingStore', () => {
  it('writes with the list’s id and revision, and keeps the answer without fetching every list again', async () => {
    const saved = list({ revision: 5, title: 'Saved' });
    const h = harness([list({ id: 'other' }), saved]);
    h.post.mockResolvedValueOnce({ list: saved });
    const result = await h.store.getState().action('save', list(), listInput(list()));
    expect(result).toEqual(saved);
    expect(h.post).toHaveBeenCalledWith({ operation: 'save', id: 'l1', revision: 4, input: listInput(list()) });
    expect(h.snapshot).not.toHaveBeenCalled();
    expect(h.store.getState().lists).toEqual([saved]);
    expect(h.store.getState().busy).toBe(false);
  });

  it('creates without an id or revision, and omits the idempotency key when there is none', async () => {
    const h = harness();
    await h.store.getState().action('create', null, { title: 'New' });
    expect(h.post.mock.calls[0][0]).toEqual({ operation: 'create', input: { title: 'New' } });
  });

  it('sends the idempotency key when one is given, so a replayed create collapses', async () => {
    const h = harness();
    await h.store.getState().action('create', null, { title: 'New' }, '3f2504e0-4f89-41d3-9a0c-0305e82c3301');
    expect(h.post.mock.calls[0][0]).toEqual({
      operation: 'create',
      input: { title: 'New' },
      idempotencyKey: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    });
  });

  it('surfaces a stale-revision 409 as the server’s message and returns nothing', async () => {
    const h = harness();
    h.post.mockRejectedValueOnce(new ApiError({ status: 409, message: 'This list changed on another device. Refresh before saving.' }));
    const result = await h.store.getState().action('save', list(), {});
    expect(result).toBeNull();
    expect(h.store.getState().error).toBe('This list changed on another device. Refresh before saving.');
    expect(h.snapshot).not.toHaveBeenCalled();
  });

  it('drops the list locally on delete', async () => {
    const h = harness([]);
    h.store.setState({ lists: [list(), list({ id: 'keep' })] });
    h.post.mockResolvedValueOnce({ ok: true });
    h.snapshot.mockImplementationOnce(async () => {
      throw new Error('offline');
    });
    const result = await h.store.getState().action('delete', list(), {});
    expect(result).toBeNull();
    expect(h.store.getState().lists.map((value) => value.id)).toEqual(['keep']);
  });

  it('ignores a second action while one is in flight', async () => {
    const h = harness();
    let release: (value: ShoppingResult) => void = () => undefined;
    h.post.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
    const first = h.store.getState().action('save', list(), {});
    expect(await h.store.getState().action('save', list(), {})).toBeNull();
    release({ list: list() });
    await first;
    expect(h.post).toHaveBeenCalledTimes(1);
  });

  it('shares and revokes through the same write, token in and out', async () => {
    const h = harness();
    h.post.mockResolvedValueOnce({ list: list({ shareToken: 'tok' }) });
    expect((await h.store.getState().action('share', list(), {}))?.shareToken).toBe('tok');
    expect(h.post.mock.calls[0][0]).toMatchObject({ operation: 'share', id: 'l1', revision: 4 });
    h.post.mockResolvedValueOnce({ list: list({ shareToken: null }) });
    expect((await h.store.getState().action('revoke', list({ shareToken: 'tok' }), {}))?.shareToken).toBeNull();
    expect(h.post.mock.calls[1][0].operation).toBe('revoke');
  });

  it('parses on the server, with no list, and returns the items', async () => {
    const h = harness();
    h.post.mockResolvedValueOnce({ items: [{ id: 'p', name: 'milk', category: 'Dairy & Eggs', quantity: '2', size: 'bottles', notes: '', checked: false }] });
    const items = await h.store.getState().parse('2 bottles of milk');
    expect(h.post).toHaveBeenCalledWith({ operation: 'parse', input: { text: '2 bottles of milk' } });
    expect(items.map((value) => value.name)).toEqual(['milk']);
  });

  it('keeps the error from a failed refresh and clears it on the next good one', async () => {
    const h = harness();
    h.snapshot.mockRejectedValueOnce(new Error('Nexdo could not reach the server.'));
    await h.store.getState().refresh();
    expect(h.store.getState().error).toBe('Nexdo could not reach the server.');
    await h.store.getState().refresh();
    expect(h.store.getState().error).toBeNull();
  });
});

describe('photos and ticks', () => {
  const row = (id: string, extra: Partial<GroceryList['items'][number]> = {}) => ({ id, name: id, category: 'Pantry', quantity: '1', size: '', notes: '', checked: false, ...extra });

  it('asks for lists without photos and sends an unchanged photo by name', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const api = createApiClient({
      baseUrl: 'https://api.example.com',
      fetch: async (url, init) => {
        calls.push({ url: String(url), init: init ?? {} });
        return new Response(JSON.stringify({ lists: [], items: [{ id: 'a', imageData: '/9j/A' }] }), { status: 200 });
      },
    });
    await shoppingApi.lists(api);
    expect(await shoppingApi.photos('l 1', api)).toEqual(new Map([['a', '/9j/A']]));
    const items = [row('a', { imageRef: 'a', imageData: '/9j/A' }), row('b', { imageRef: 'b' }), row('c', { imageData: '/9j/NEW' }), row('d', { imageData: null })];
    await shoppingApi.post({ operation: 'save', id: 'l1', revision: 4, input: listInput(list({ items })) }, api);
    expect(calls.map((call) => call.url)).toEqual(['https://api.example.com/api/shopping?view=logos', 'https://api.example.com/api/shopping?photos=l%201', 'https://api.example.com/api/shopping']);
    const sent = JSON.parse(String(calls[2].init.body)).input.items;
    // A photo that never loaded is named, never sent as "none".
    expect(sent.map((item: Record<string, unknown>) => [item.imageRef, item.imageData])).toEqual([['a', undefined], ['b', undefined], [undefined, '/9j/NEW'], [undefined, null]]);
  });

  it('ticks one item without the rest of the list', async () => {
    const h = harness();
    const value = list({ items: [row('a', { imageRef: 'a', imageData: '/9j/A' }), row('b')] });
    h.store.setState({ lists: [value] });
    h.post.mockResolvedValueOnce({ ok: true, revision: 5 });
    expect(await h.store.getState().check(value, 'a', true)).toBe(5);
    expect(h.post).toHaveBeenCalledWith({ operation: 'check', id: 'l1', revision: 4, input: { itemId: 'a', checked: true } });
    expect(h.snapshot).not.toHaveBeenCalled();
    expect(h.store.getState().lists[0]).toMatchObject({ revision: 5, items: [{ checked: true, imageData: '/9j/A' }, { checked: false }] });
  });

  it('leaves the list alone and says why when a tick is refused', async () => {
    const h = harness();
    const value = list({ items: [row('a')] });
    h.store.setState({ lists: [value] });
    h.post.mockRejectedValueOnce(new ApiError({ status: 409, message: 'This list changed on another device. Refresh before saving.' }));
    expect(await h.store.getState().check(value, 'a', true)).toBeNull();
    expect(h.store.getState()).toMatchObject({ lists: [value], busy: false, error: 'This list changed on another device. Refresh before saving.' });
  });

  it('keeps photos through a save, including for items the server gave new ids', async () => {
    const h = harness();
    const sent = listInput(list({ items: [row('a', { imageRef: 'a', imageData: '/9j/A' }), row('new', { imageData: '/9j/N' })] }));
    h.post.mockResolvedValueOnce({ list: list({ revision: 5, items: [row('a', { imageRef: 'a' }), row('server', { imageRef: 'server' })] }) });
    const saved = await h.store.getState().action('save', list(), sent);
    expect(saved?.items.map((item) => item.imageData)).toEqual(['/9j/A', '/9j/N']);
  });

  it('loads a list’s photos and keeps them over a refresh until the list changes', async () => {
    const bare = list({ items: [row('a', { imageRef: 'a' })] });
    const h = harness([bare]);
    h.photos.mockResolvedValue(new Map([['a', '/9j/A']]));
    await h.store.getState().refresh();
    await h.store.getState().loadPhotos('l1');
    expect(h.store.getState().lists[0].items[0].imageData).toBe('/9j/A');
    await h.store.getState().refresh();
    expect(h.store.getState().lists[0].items[0].imageData).toBe('/9j/A');
    h.snapshot.mockResolvedValueOnce({ lists: [{ ...bare, revision: 9 }] });
    await h.store.getState().refresh();
    expect(h.store.getState().lists[0].items[0].imageData).toBeUndefined();
  });
});
