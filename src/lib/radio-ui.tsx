import type { ReactNode } from 'react';
type Parts = { children: ReactNode };
export const Panel = ({ children }: Parts) => <div className="mix-tools">{children}</div>;
export const Row = ({ children }: Parts) => <div className="air-row">{children}</div>;
export const Label = ({ children }: Parts) => <p>{children}</p>;
export const Action = ({
  title,
  press,
  active,
  disabled,
}: {
  title: string;
  press: () => void;
  active?: boolean;
  disabled?: boolean;
}) => (
  <button onClick={press} disabled={disabled} aria-pressed={active}>
    {title}
  </button>
);
export const Entry = ({
  title,
  value,
  set,
  limit = 500,
}: {
  title: string;
  value: string;
  set: (v: string) => void;
  limit?: number;
}) => (
  <label>
    {title}
    <textarea aria-label={title} value={value} rows={2} maxLength={limit} onChange={(e) => set(e.target.value)} />
  </label>
);
export const Link = ({ url, title }: { url: string; title: string }) => (
  <a href={url} target="_blank" rel="noopener noreferrer">
    {title} ↗
  </a>
);
export function approve(message: string, run: () => void) {
  if (confirm(message)) run();
}
export async function share(code: string) {
  await navigator.clipboard.writeText(code);
  return 'Station code copied. Paste it in My stations to import.';
}
export async function post<T>(body: object, path = '/api/listen/studio'): Promise<T> {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Try again later.');
  return result;
}
