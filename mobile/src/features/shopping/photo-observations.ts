import type { GroceryItem, ShoppingRecognition } from '../../api/shopping';
import { CATEGORIES } from './model';
export type PhotoObservations = { labels: string[]; text: string[] };
/** Match iOS's text-only guard: discard contact data, URLs, control chars and long numbers before calling AI. */
export function screenedObservations(input: PhotoObservations): PhotoObservations {
  const clean = (values: string[], max: number) => [...new Set(values.map(v=>v.trim()).filter(v=>v.length > 0 && v.length <= 160 &&
    !/[\u0000-\u001f\u007f]/u.test(v) && !/@|https?:\/\/|www\.|(?:\d[\s().-]*){7}/i.test(v)))].slice(0,max);
  return { labels: clean(input.labels,6), text: clean(input.text,16) };
}
export function fillMissingPhotoFields(item: GroceryItem, result: ShoppingRecognition): GroceryItem {
  if (!['high','medium'].includes(result.confidence) || !result.name?.trim() || !CATEGORIES.some(category=>category===result.category)) return item;
  const blank = (v?: string | null) => !v?.trim();
  return { ...item, name: blank(item.name) ? result.name : item.name,
    category: blank(item.category) || item.category==='Other' ? result.category : item.category,
    brand: blank(item.brand) && !blank(result.brand) ? result.brand : item.brand,
    size: blank(item.size) && !blank(result.size) ? result.size : item.size,
    notes: blank(item.notes) && !blank(result.notes) ? result.notes : item.notes,
    quantity: blank(item.quantity) ? '1' : item.quantity };
}
