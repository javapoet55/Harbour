import { base64Bytes, compactCachedPhoto } from './image';
import * as fs from 'expo-file-system/legacy';
import type { GroceryList } from '../../api/shopping';

// The shopping.active snapshot in AsyncStorage is the index. Large binary photos
// live in private app storage, outside Android's database and cursor size limits.
const directory = (account: string) => fs.documentDirectory + 'shopping-' + encodeURIComponent(account) + '/';
const filename = (list: string, ref: string) => encodeURIComponent(list) + '~' + encodeURIComponent(ref) + '.img';
const eligible = (list: GroceryList) => !list.completedAt && (!list.role || list.role === 'owner');
let writes = Promise.resolve();

export function cachePhotos(account: string, lists: GroceryList[], previous: GroceryList[]) {
  if (!fs.documentDirectory) return;
  const folder = directory(account);
  writes = writes.then(async () => {
    const keep = new Set<string>();
    const changes = new Map<string, string>();
    for (const list of lists.filter(eligible)) {
      const old = previous.find(l => l.id === list.id);
      if (old === list && !list.items.some(i => i.imageRef)) continue;
      const known = new Map(old?.items.map(i => [i.imageRef, i.imageData]));
      for (const { imageRef, imageData } of list.items) {
        if (!imageRef) continue;
        const name = filename(list.id, imageRef);
        keep.add(name);
        if (imageData && imageData !== known.get(imageRef) && imageData.length <= 2_000_000) changes.set(name, imageData);
      }
    }
    if (!(await fs.getInfoAsync(folder)).exists) {
      if (!changes.size) return;
      await fs.makeDirectoryAsync(folder, { intermediates: true });
    }
    const existing = new Map<string, number>();
    let bytes = 0;
    for (const name of await fs.readDirectoryAsync(folder)) {
      const path = folder + name;
      if (!keep.has(name)) await fs.deleteAsync(path, {idempotent: true});
      else {
        const info = await fs.getInfoAsync(path);
        if (info.exists) {
          bytes += info.size;
          existing.set(name, info.size);
        }
      }
    }
    for (const [name, source] of changes) {
      try {
        const data = await compactCachedPhoto(source);
        const next = bytes - (existing.get(name) ?? 0) + base64Bytes(data);
        if (next > 32 * 1024 * 1024) continue;
        await fs.writeAsStringAsync(folder + name, data, {encoding: fs.EncodingType.Base64});
        bytes = next;
      } catch { /* A bad image must not prevent caching the other rows. */ }
    }
  }).catch(() => { /* Storage failure must never block cart sync. */ });
  return writes;
}

export async function cachedPhotos(account: string, list: GroceryList) {
  const found = new Map<string, string>();
  if (!fs.documentDirectory || !eligible(list)) return found;
  await writes;
  for (const { imageRef } of list.items) {
    if (!imageRef) continue;
    try {
      const data = await fs.readAsStringAsync(directory(account) + filename(list.id, imageRef), {encoding: fs.EncodingType.Base64});
      if (data) found.set(imageRef, data);
    } catch { /* Missing photos use the bundled fallback. */ }
  }
  return found;
}
