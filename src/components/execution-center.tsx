'use client';

import { useEffect, useState } from 'react';
import type { AiUsageSummary } from '@/lib/ai-usage-summary';
import {
  categories,
  type ExecutionPage,
  type Category,
  type AnalyticsDays,
  type ExecutionAnalytics,
  type ExecutionMetrics,
} from '@/lib/execution-center';

export function ExecutionCenter({ compact = false }: { compact?: boolean }) {
  const [category, setCategory] = useState<Category | ''>('');
  const [cursor, setCursor] = useState('');
  const [days, setDays] = useState<AnalyticsDays>(30);
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState<{
    key: string;
    data?: ExecutionPage;
    error?: boolean;
  }>();
  const key = JSON.stringify([category, cursor, version, compact, days]);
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
    if (!compact) params.set('analyticsDays', String(days));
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
  }, [key, category, cursor, compact, days]);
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
          <div className="grid gap-2">
            <label>Analytics period{' '}
              <select value={days} onChange={(e) => setDays(Number(e.target.value) as AnalyticsDays)}>
                <option value={7}>Last 7 days</option><option value={30}>Last 30 days</option><option value={90}>Last 90 days</option>
              </select>
            </label>
            {data.analytics && <AnalyticsPanel analytics={data.analytics} />}
            {data.aiUsage ? <AiUsagePanel usage={data.aiUsage}/> : <p>AI usage and cost data unavailable.</p>}
          </div>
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

function AnalyticsPanel({ analytics }: { analytics: ExecutionAnalytics }) {
  const m = analytics.totals;
  return <section aria-label="Execution analytics" className="grid gap-3 rounded-xl border border-[var(--line)] p-3">
    <h2 className="text-lg font-semibold">Execution analytics</h2>
    <small>Records created in the selected period · latest known status · updated {new Date(analytics.asOf).toLocaleString()}</small>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {([['Execution records', m.total], ['Provider accepted', m.providerAccepted], ['Store-confirmed pickups', m.storeConfirmed], ['Ready for pickup', m.storeReady], ['Rejected submissions', m.rejected], ['Uncertain / unknown', m.uncertain]] as const).map(([label, n]) => (
        <div key={label} className="rounded-lg border border-[var(--line)] p-2"><strong className="block text-xl">{n}</strong><small>{label}</small></div>
      ))}
    </div>
    {!m.total ? <p>No execution records in this period.</p> : <div className="grid gap-2">
      {Object.entries(categories).map(([key, label]) => <div key={key}>
        <div className="flex justify-between"><span>{label}</span><span>{m.counts[key as Category]}</span></div>
        <progress className="w-full" aria-label={label} value={m.counts[key as Category]} max={m.total} />
      </div>)}
    </div>}
    <h3 className="font-semibold">Agent breakdown</h3>
    {([['Email Execute', analytics.agents.email], ['Shopping List Agent', analytics.agents.shopping]] as [string, ExecutionMetrics][]).map(([name, value]) =>
      <div key={name} className="rounded-lg border border-[var(--line)] p-2"><strong>{name}</strong><p>{value.total} records · {value.providerAccepted} provider accepted · {value.rejected} rejected · {value.uncertain} uncertain</p>{name === 'Shopping List Agent' && <p>{value.storeConfirmed} confirmed · {value.storeReady} ready</p>}</div>)}
    <small>Provider acceptance is not proof of delivery. Outcome metrics can overlap; this is a current snapshot, not a count of every attempt or retry.</small>
  </section>;
}

const usageUsd = (value: number | null) => value === null ? 'Unavailable' : '$' + value.toFixed(6);
const usageNumber = (value: number | null) => value === null ? 'Unavailable' : value.toLocaleString();
function AiUsagePanel({usage}: {usage: AiUsageSummary}) {
  const m=usage.totals;
  return <section aria-label="AI usage and cost tracking" className="grid gap-3 rounded-xl border border-[var(--line)] p-3">
    <h2 className="text-lg font-semibold">AI Usage & Cost</h2>
    <small>Recorded OpenAI server API usage in the selected period</small>
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
      {([['API requests',usageNumber(m.requests)],['Estimated USD (priced only)',usageUsd(m.estimatedCostUsd)],['Reported input tokens',usageNumber(m.inputTokens)],['Reported output tokens',usageNumber(m.outputTokens)],['Priced requests',m.pricedRequests+'/'+m.requests],['Non-2xx or no response',usageNumber(m.nonSuccessfulRequests)]] as const).map(([label,value]) =>
        <div key={label} className="rounded-lg border border-[var(--line)] p-2"><strong className="block text-lg break-all">{value}</strong><small>{label}</small></div>)}
    </div>
    {!m.requests ? <p>No attributed API receipts in this period.</p> : <details><summary>Usage by feature and model</summary><ul className="grid gap-2">
      {usage.groups.map(g=><li key={JSON.stringify([g.feature,g.operation,g.model])} className="border-t border-[var(--line)] pt-2">
        <strong>{g.feature}</strong><p>{g.model} · {g.operation}</p><p>{g.requests} requests · {g.pricedRequests} priced · {usageUsd(g.estimatedCostUsd)} estimated</p><small>{usageNumber(g.inputTokens)} input / {usageNumber(g.outputTokens)} output tokens reported</small>
      </li>)}
    </ul></details>}
    <small>Estimates are not customer charges or provider invoices. Unpriced requests, unrecorded activity, Realtime voice, external service fees, discounts and taxes are excluded.</small>
  </section>;
}
