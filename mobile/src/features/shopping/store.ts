import AsyncStorage from '@react-native-async-storage/async-storage';
import {useSession} from '../../store/session';
import { createStore, useStore } from 'zustand';

import { messages } from '../../api/client';
import {
  shoppingApi,
  type GroceryItem,
  type GroceryList,
  type ShoppingAlternativeInput,
  type ShoppingAlternativesResponse,
  type ShoppingEnvelope,
  type ShoppingOperation,
  type ShoppingResult,
  type ShoppingSnapshot,
  type TranscriptionSession,
} from '../../api/shopping';
import { cachePhotos, cachedPhotos } from './photoCache';
import { photosOf, placed, toggled, withPhotos, withSentPhotos } from './model';

/**
 * `ShoppingStore` (ios/App/ShoppingStore.swift:9-38).
 *
 * `action` sends the list's `revision` with every write. A write against a stale revision is refused
 * by the server with 409 "This list changed on another device. Refresh before saving.", and — as in
 * Swift — that message is simply shown: the screen keeps the local edits and offers "Retry Save" and
 * "Discard local edits and reload".
 */

export type ShoppingDeps = {
  lists: () => Promise<ShoppingSnapshot>;
  photos: (listId: string) => Promise<ReadonlyMap<string, string>>;
  post: (envelope: ShoppingEnvelope) => Promise<ShoppingResult>;
  alternatives: (input: ShoppingAlternativeInput) => Promise<ShoppingAlternativesResponse>;
  transcriptionSession: () => Promise<TranscriptionSession>;
};

export type ShoppingState = {
  invites?:ShoppingSnapshot['invites'];
  lists: GroceryList[];
  busy: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  /** Returns the list the server answered with, or `null` on failure, on delete, or while busy. */
  action: (operation: Exclude<ShoppingOperation, 'parse' | 'alternatives' | 'check'>, list: GroceryList | null, input: unknown, idempotencyKey?: string) => Promise<GroceryList | null>;
  /**
   * Ticks or unticks one item without sending or fetching the rest of the list. Answers with the list's new
   * revision, or `null` on failure or while busy. Refused like a save when the list changed elsewhere.
   */
  check: (list: GroceryList, itemId: string, checked: boolean) => Promise<number | null>;
  /** The open list's photos, by item id; `null` when they could not be loaded (the drawn artwork stays). */
  loadPhotos: (listId: string) => Promise<ReadonlyMap<string, string> | null>;
  parse: (text: string) => Promise<GroceryItem[]>;
  /**
   * `alternatives(for:refresh:)` (ShoppingStore.swift:39-53). Never touches `busy` or `error`. An answer
   * is reused for five minutes per item (name, category, quantity, size, brand, barcode) unless
   * `refresh`; the cache empties when it reaches 30. Every failure is thrown — there is no local
   * fallback any more, so the screen shows the error.
   */
  alternatives: (item: Pick<GroceryItem, 'name' | 'category' | 'quantity' | 'size' | 'brand' | 'barcode'>, refresh?: boolean) => Promise<ShoppingAlternativesResponse>;
  credential: () => Promise<TranscriptionSession>;
  setError: (error: string | null) => void;
  reset: () => void;
};

function describe(error: unknown): string {
  return error instanceof Error && error.message ? error.message : messages.invalidResponse;
}

/** `alternativeCache` (ShoppingStore.swift:16, :40-47): five minutes, at most 30 entries. */
export const ALTERNATIVES_CACHE_MS = 300_000;
const ALTERNATIVES_CACHE_LIMIT = 30;

export function createShoppingStore(deps: ShoppingDeps, now: () => number = Date.now) {
  let warmup = 0;
  const alternativeCache = new Map<string, { at: number; response: ShoppingAlternativesResponse }>();
  return createStore<ShoppingState>()((set, get) => ({
    lists: [],
    busy: false,
    error: null,

    async refresh() {
      const generation = ++warmup;
      const account = useSession.getState().profile?.id;
      try {
        const snapshot = await deps.lists();
        // Photos already loaded still belong to a list whose revision has not moved.
        set((state) => ({
          invites:snapshot.invites,
          lists: snapshot.lists.map((list) => {
            const before = state.lists.find((value) => value.id === list.id);
            return before?.revision === list.revision ? withPhotos(list, photosOf(before)) : list;
          }),
          error: null,
        }));
        if (account && !snapshot.lists.some(l => l.offline)) {
          // One request at a time, separate from the visible list's load.
          void (async () => {
            for (const list of get().lists) {
              if (list.completedAt || (list.role && list.role !== 'owner') ||
                  !list.items.some(item => item.imageRef && !item.imageData)) continue;
              const saved = await cachedPhotos(account, list);
              if (generation !== warmup || account !== useSession.getState().profile?.id) return;
              const current = get().lists.find(l => l.id === list.id);
              if (current?.revision === list.revision &&
                  current.items.some(item => item.imageRef && !item.imageData && !saved.has(item.imageRef))) {
                await get().loadPhotos(list.id);
              }
            }
          })();
        }
      } catch (error) {
        set({ error: describe(error) });
      }
    },

    async action(operation, list, input, idempotencyKey) {
      if (get().busy) return null;
      set({ busy: true, error: null });
      try {
        const envelope: ShoppingEnvelope = { operation, input, ...(list ? { id: list.id, revision: list.revision } : {}), ...(idempotencyKey ? { idempotencyKey } : {}) };
        const result = await deps.post(envelope);
        const sent = (input as Partial<GroceryList> | null | undefined)?.items ?? list?.items;
        const value = result.list ? withSentPhotos(result.list, sent) : null;
        if (value) set((state) => ({ lists: placed(state.lists, value) }));
        if (operation === 'delete' && list) set((state) => ({ lists: state.lists.filter((item) => item.id !== list.id) }));
        // The answer says everything about a write, except that completing also finishes the old list.
        if (operation === 'complete') await get().refresh();
        return value;
      } catch (error) {
        set({ error: describe(error) });
        return null;
      } finally {
        set({ busy: false });
      }
    },

    async check(list, itemId, checked) {
      if (get().busy) return null;
      set({ busy: true, error: null });
      try {
        const { revision } = await deps.post({ operation: 'check', id: list.id, revision: list.revision, input: { itemId, checked } });
        if (revision === undefined) throw new Error(messages.invalidResponse);
        const apply = (value: GroceryList) => (value.items.find((item) => item.id === itemId)?.checked === checked ? value : toggled(value, itemId));
        set((state) => ({ lists: state.lists.map((value) => (value.id === list.id ? { ...apply(value), revision } : value)) }));
        return revision;
      } catch (error) {
        set({ error: describe(error) });
        return null;
      } finally {
        set({ busy: false });
      }
    },

    async loadPhotos(listId) {
      const account = useSession.getState().profile?.id;
      const source = get().lists.find(l => l.id === listId);
      if (source?.offline && account) return cachedPhotos(account, source);
      try {
        const photos = await deps.photos(listId);
        if (account !== useSession.getState().profile?.id ||
            source?.revision !== get().lists.find(l => l.id === listId)?.revision) return null;
        set((state) => ({ lists: state.lists.map((value) => (value.id === listId ? withPhotos(value, photos) : value)) }));
        return photos;
      } catch {
        if (source && account && account === useSession.getState().profile?.id) {
          const saved = await cachedPhotos(account, source);
          if (saved.size) return saved;
        }
        return null;
      }
    },

    async parse(text) {
      const result = await deps.post({ operation: 'parse', input: { text } });
      return result.items ?? [];
    },

    async alternatives(item, refresh = false) {
      const key = [item.name, item.category, item.quantity, item.size, item.brand ?? '', item.barcode ?? ''].join('|');
      const cached = alternativeCache.get(key);
      if (!refresh && cached && now() - cached.at < ALTERNATIVES_CACHE_MS) return cached.response;
      // `ShoppingAlternativeInput` (ShoppingStore.swift:11) also carries the brand and barcode when known.
      const response = await deps.alternatives({
        name: item.name,
        category: item.category,
        quantity: item.quantity,
        size: item.size,
        ...(item.brand ? { brand: item.brand } : {}),
        ...(item.barcode ? { barcode: item.barcode } : {}),
      });
      if (alternativeCache.size >= ALTERNATIVES_CACHE_LIMIT) alternativeCache.clear();
      alternativeCache.set(key, { at: now(), response });
      return response;
    },

    credential: () => deps.transcriptionSession(),

    setError: (error) => set({ error }),

    reset: () => {
      warmup++;
      alternativeCache.clear();
      set({ invites:[],lists: [], busy: false, error: null });
    },
  }));
}

export const shoppingStore = createShoppingStore({
  lists: () => mobileLists(),
  photos: (listId) => shoppingApi.photos(listId),
  post: (envelope) => shoppingApi.post(envelope),
  alternatives: (input) => shoppingApi.alternatives(input),
  transcriptionSession: () => shoppingApi.transcriptionSession(),
});

export function useShopping<T>(selector: (state: ShoppingState) => T): T {
  return useStore(shoppingStore, selector);
}

async function mobileLists():Promise<ShoppingSnapshot>{
 const account=useSession.getState().profile?.id;
 const key='shopping.active.'+account;
 try{
  const snapshot=await shoppingApi.lists(undefined,true);
  if(account!==useSession.getState().profile?.id)throw new Error('Account changed.');
  return snapshot;
 }catch(e){
  if(account && (e as {code?:string}).code==='NETWORK'){
   const saved=await AsyncStorage.getItem(key);
   if(saved && account === useSession.getState().profile?.id)return {lists:JSON.parse(saved).map((l:GroceryList)=>({...l,offline:true}))};
  }
  throw e;
 }
}

// Never cache a family's copy, link token, notes or inline images. Offline snapshots are
// read-only outside cart mode, so omitted fields cannot be sent back on a save.
shoppingStore.subscribe((state,previous)=>{
 const account=useSession.getState().profile?.id;
 if(!account||state.lists===previous.lists||state.lists.some(l=>l.offline))return;
 void cachePhotos(account,state.lists,previous.lists);
 const lists=state.lists.filter(l=>!l.completedAt&&(!l.role||l.role==='owner')).map(l=>({
  id:l.id,title:l.title,date:l.date,timeZone:l.timeZone,weekly:l.weekly,revision:l.revision,storeName:l.storeName,storePlaceId:l.storePlaceId,
  budgetCents:l.budgetCents,role:'owner',items:l.items.map(({id,name,category,quantity,size,brand,barcode,checked,imageRef,priceCents})=>({id,name,category,quantity,size,brand,barcode,checked,imageRef,priceCents,notes:''}))
 }));
 void AsyncStorage.setItem('shopping.active.'+account,JSON.stringify(lists)).catch(()=>{});
});
