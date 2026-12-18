export type UsageMetrics = {
  requests: number;
  pricedRequests: number;
  nonSuccessfulRequests: number;
  inputTokens: number | null;
  outputTokens: number | null;
  estimatedCostUsd: number | null;
};
export type UsageGroup = UsageMetrics & { feature: string; operation: string; model: string };
export type AiUsageSummary = {
  from: string;
  asOf: string;
  totals: UsageMetrics;
  groups: UsageGroup[];
};
export type RawUsageGroup = {
  feature: string;
  operation: string;
  model: string | null;
  status: number;
  _count: { _all: number; costUsd: number };
  _sum: { inputTokens: number | null; outputTokens: number | null; costUsd: number | null };
};
function empty(): UsageMetrics {
  return {requests:0, pricedRequests:0, nonSuccessfulRequests:0, inputTokens:null, outputTokens:null, estimatedCostUsd:null};
}
function sum(a: number | null, b: number | null): number | null {
  if (a === null && b === null) return null;
  return (a ?? 0) + (b ?? 0);
}
function add(metrics: UsageMetrics, row: RawUsageGroup) {
  metrics.requests += row._count._all;
  metrics.pricedRequests += row._count.costUsd;
  if (row.status < 200 || row.status >= 300) metrics.nonSuccessfulRequests += row._count._all;
  metrics.inputTokens = sum(metrics.inputTokens,row._sum.inputTokens);
  metrics.outputTokens = sum(metrics.outputTokens,row._sum.outputTokens);
  metrics.estimatedCostUsd = sum(metrics.estimatedCostUsd,row._sum.costUsd);
}
export function summarizeAiUsage(rows: RawUsageGroup[], from: Date, now: Date): AiUsageSummary {
  const totals = empty();
  const groups = new Map<string, UsageGroup>();
  for (const row of rows) {
    const model = row.model || 'Unknown';
    const key = JSON.stringify([row.feature,row.operation,model]);
    const group = groups.get(key) ?? {...empty(),feature:row.feature,operation:row.operation,model};
    add(group,row);add(totals,row);groups.set(key,group);
  }
  return {from:from.toISOString(),asOf:now.toISOString(),totals,groups:[...groups.values()].sort((a,b)=>(b.estimatedCostUsd??-1)-(a.estimatedCostUsd??-1)||b.requests-a.requests||a.feature.localeCompare(b.feature)||a.operation.localeCompare(b.operation)||a.model.localeCompare(b.model))};
}
