'use client';

import { useEffect, useState } from 'react';
import {
  categories,
  type ExecutionPage,
  type Category,
} from '@/lib/execution-center';

export function ExecutionCenter({ compact = false }: { compact?: boolean }) {
  const [category, setCategory] = useState<Category | ''>('');
  const [cursor, setCursor] = useState('');
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    data?: ExecutionPage;
    error?: boolean;
  }>();
  const key = JSON.stringify([category, cursor, version, compact]);
  const refresh = () => {
    setCursor('');
    setVersion((v) => v + 1);
  };
  useEffect(() => {
    const resume = () => { if (!document.hidden) setVersion((v) => v + 1); };
    window.addEventListener('focus', resume);
    window.addEventListener('pageshow', resume);
    document.addEventListener('visibilitychange', resume);
    return () => {
      window.removeEventListener('focus', resume);
      window.removeEventListener('pageshow', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ limit: compact ? '1' : '25' });
    if (category) params.set('category', category);
    if (cursor) params.set('cursor', cursor);
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      if (controller.signal.aborted) return;
      if (!document.hidden) await fetch('/api/execution-center?' + params, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error();
        const data: ExecutionPage = await res.json();
        if (!controller.signal.aborted) setResult({ key, data });
      })
      .catch(() => {
        if (!controller.signal.aborted) setResult({ key, error: true });
      });
      if (!controller.signal.aborted) timer = setTimeout(poll, 15000);
    };
    void poll();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [key, category, cursor, compact]);
  const current = result?.key === key ? result : undefined;
  const data = current?.data;
  return (
    <section
      aria-label={compact ? 'NexDo Execute' : 'AI Execution Center'}
      className="my-3 grid gap-3 rounded-xl border border-[var(--line)] bg-[var(--bg-elev)] p-4"
    >
      {compact ? (
        <h2 className="text-lg font-semibold">
          <a href="/execution-center">NexDo Execute ›</a>
        </h2>
      ) : (
        <><h1 className="text-2xl font-semibold">AI Execution Center</h1><small>Updates every 15 seconds while open</small></>
      )}
      {current?.error ? (
        <p role="alert">
          Execution history unavailable.{' '}
          <button className="underline" onClick={refresh}>
            Try again
          </button>
        </p>
      ) : !data ? (
        <p role="status">Loading executions…</p>
      ) : compact ? (
        <a href="/execution-center">
          {data.counts.approval} awaiting approval · {data.counts.waiting}{' '}
          waiting · {data.counts.attention} need attention
        </a>
      ) : (
        <>
          <label>
            Show executions{' '}
            <select
              value={category}
              onChange={(e) => {
                setCursor('');
                setCategory(e.target.value as Category | '');
              }}
            >
              <option value="">
                All ({Object.values(data.counts).reduce((sum, n) => sum + n, 0)}
                )
              </option>
              {Object.entries(categories).map(([value, label]) => (
                <option key={value} value={value}>
                  {label} ({data.counts[value as Category]})
                </option>
              ))}
            </select>
          </label>
          <button className="justify-self-start underline" onClick={refresh}>
            Refresh history
          </button>
          {!data.items.length && <p>No executions in this view.</p>}
          <ol
            aria-label="Execution history, newest created first"
            className="grid gap-3"
          >
            {data.items.map((item) => (
              <li
                key={item.id}
                className="grid gap-1 border-t border-[var(--line)] pt-3"
              >
                <small>
                  {item.agent === 'email'
                    ? 'Email Execute'
                    : 'Shopping List Agent'}{' '}
                  · {categories[item.category]}
                </small>
                {item.taskAvailable ? (
                  <a
                    className="font-semibold underline"
                    href={'/tasks?task=' + encodeURIComponent(item.taskId)}
                  >
                    {item.title}
                  </a>
                ) : (
                  <strong>{item.title}</strong>
                )}
                <p>{item.detail}</p>
                <small>
                  Created{' '}
                  <time dateTime={item.createdAt}>
                    {new Date(item.createdAt).toLocaleString()}
                  </time>
                  {item.submittedAt && (
                    <>
                      {' '}
                      ·{' '}
                      {item.agent === 'email'
                        ? 'Accepted'
                        : 'Submission started'}{' '}
                      {new Date(item.submittedAt).toLocaleString()}
                    </>
                  )}
                </small>
                {item.reviewUrl && (
                  <a className="underline" href={item.reviewUrl}>
                    {item.agent === 'shopping'
                      ? 'Open trip review'
                      : 'Review email'}
                  </a>
                )}
              </li>
            ))}
          </ol>
          {cursor && <button onClick={refresh}>Newest executions</button>}
          {data.nextCursor && (
            <button onClick={() => setCursor(data.nextCursor!)}>
              Older executions
            </button>
          )}
        </>
      )}
    </section>
  );
}
