// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GroceryItem, GroceryList } from '@/lib/shopping';
import { ShoppingDetail } from './shopping-detail';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }) }));
vi.mock('next/link', async () => {
  const { createElement } = await import('react');
  return { default: ({ href, children }: { href: string; children: React.ReactNode }) => createElement('a', { href }, children) };
});

const item = (over: Partial<GroceryItem>): GroceryItem => ({ id: crypto.randomUUID(), name: 'Bread', category: 'Bakery', quantity: '1', size: '', notes: '', checked: false, ...over }) as GroceryItem;
const stored: GroceryList = { id: 'list-1', title: 'Groceries', date: '2030-09-21', timeZone: 'UTC', weekly: false, revision: 3, completedAt: null, items: [item({ id: 'bread' })] } as GroceryList;

type Sent = { operation: string; input: { text?: string; items?: GroceryItem[] } };
let root: Root;
let sent: Sent[];
let parseAnswer: (text: string) => Response | Promise<Response>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers({ shouldAdvanceTime: true });
  sent = [];
  parseAnswer = () => Response.json({ items: [] });
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (!init?.body) return Response.json({ lists: [stored] });
    const body = JSON.parse(String(init.body)) as Sent;
    sent.push(body);
    if (body.operation === 'parse') return parseAnswer(body.input.text ?? '');
    return Response.json({ list: { ...stored, revision: stored.revision + 1, items: body.input.items } });
  }));
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const input = () => document.querySelector<HTMLInputElement>('input[aria-label="Add an item"]')!;
async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text);
    input().dispatchEvent(new Event('input', { bubbles: true }));
  });
}
const submit = () => act(async () => { input().form!.requestSubmit(); });
/** Lets the pending save go out, and returns the items it sent. */
async function saved() {
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  return sent.filter((body) => body.operation === 'save').at(-1)?.input.items ?? [];
}

it('has the server read a single typed item, so it gets its amount and aisle', async () => {
  parseAnswer = () => Response.json({ items: [item({ id: 'x', name: 'milk', category: 'Dairy & Eggs', quantity: '2', size: 'gallons' })] });
  await act(async () => root.render(<ShoppingDetail id="list-1" />));
  await type('2 gallons of milk');
  await submit();
  expect(sent.filter((body) => body.operation === 'parse').map((body) => body.input.text)).toEqual(['2 gallons of milk']);
  const items = await saved();
  expect(items.map((entry) => entry.name)).toEqual(['Bread', 'milk']);
  expect(items[1]).toMatchObject({ category: 'Dairy & Eggs', quantity: '2', size: 'gallons' });
  expect(input().value).toBe('');
});

it('reads a tapped suggestion the same way', async () => {
  parseAnswer = (text) => Response.json({ items: [item({ id: 'y', name: text, category: 'Dairy & Eggs' })] });
  await act(async () => root.render(<ShoppingDetail id="list-1" />));
  await type('mil');
  const chip = [...document.querySelectorAll<HTMLButtonElement>('.sp-suggest button')].find((button) => button.textContent === 'Milk')!;
  await act(async () => { chip.click(); });
  expect(sent.filter((body) => body.operation === 'parse').map((body) => body.input.text)).toEqual(['Milk']);
  expect((await saved()).at(-1)).toMatchObject({ name: 'Milk', category: 'Dairy & Eggs' });
});

it('still adds what was typed when the server cannot read it', async () => {
  parseAnswer = () => new Response('{}', { status: 503 });
  await act(async () => root.render(<ShoppingDetail id="list-1" />));
  await type('oat milk');
  await submit();
  expect((await saved()).map((entry) => entry.name)).toEqual(['Bread', 'oat milk']);
});
