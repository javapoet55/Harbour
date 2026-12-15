import type { AnalyticsDays, Category, Execution, ExecutionAnalytics, ExecutionMetrics } from './execution-center';

export type AnalyticsGroup = {
  agent: Execution['agent'];
  category: Category;
  state: string;
  submission: string;
  response: string | null;
  n: bigint | number;
};
export function analyticsStart(now: Date, days: AnalyticsDays): Date {
  return new Date(now.getTime() - days * 86400000);
}
function empty(): ExecutionMetrics {
  return { total: 0, counts: { approval: 0, waiting: 0, completed: 0, attention: 0, cancelled: 0 },
    providerAccepted: 0, storeConfirmed: 0, storeReady: 0, rejected: 0, uncertain: 0 };
}
function add(metrics: ExecutionMetrics, row: AnalyticsGroup) {
  const n = Number(row.n);
  metrics.total += n;
  metrics.counts[row.category] += n;
  if (row.submission === 'ACCEPTED') metrics.providerAccepted += n;
  if (row.agent === 'shopping' && (row.response === 'CONFIRMED' || row.response === 'READY')) metrics.storeConfirmed += n;
  if (row.agent === 'shopping' && row.response === 'READY') metrics.storeReady += n;
  if (row.submission === 'FAILED') metrics.rejected += n;
  if (row.state === 'uncertain' || row.state === 'unknown') metrics.uncertain += n;
}
export function executionAnalytics(groups: AnalyticsGroup[], days: AnalyticsDays, now: Date): ExecutionAnalytics {
  const totals = empty();
  const agents = { email: empty(), shopping: empty() };
  for (const row of groups) {
    add(totals, row);
    add(agents[row.agent], row);
  }
  return { days, from: analyticsStart(now, days).toISOString(), asOf: now.toISOString(), totals, agents };
}
