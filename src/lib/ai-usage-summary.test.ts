import { expect, it } from 'vitest';
import { summarizeAiUsage, type RawUsageGroup } from './ai-usage-summary';
const from = new Date('2026-12-01T00:00:00Z'), now = new Date('2026-12-14T00:00:00Z');
const row = (overrides: Partial<RawUsageGroup> = {}): RawUsageGroup => ({
  feature: 'Email Execute', operation: 'General AI', model: 'model', status: 200,
  _count: { _all: 1, costUsd: 1 },
  _sum: { inputTokens: 12, outputTokens: 3, costUsd: 0.0001 }, ...overrides,
});
it('keeps unknown values distinct from zero and totals independent of status and model', () => {
  const report = summarizeAiUsage([
    row(),
    row({status:429, _count:{_all:2,costUsd:0}, _sum:{inputTokens:null,outputTokens:null,costUsd:null}}),
    row({feature:'Voice', model:'free', _sum:{inputTokens:0,outputTokens:0,costUsd:0}}),
    row({feature:'Voice', model:null, status:0, _count:{_all:1,costUsd:0}, _sum:{inputTokens:null,outputTokens:null,costUsd:null}}),
  ], from, now);
  expect(report.totals).toEqual({requests:5,pricedRequests:2,nonSuccessfulRequests:3,inputTokens:12,outputTokens:3,estimatedCostUsd:0.0001});
  expect(report.groups.map(g=>[g.model,g.estimatedCostUsd,g.requests])).toEqual([['model',0.0001,3],['free',0,1],['Unknown',null,1]]);
  expect(report.from).toBe(from.toISOString());
  expect(report.asOf).toBe(now.toISOString());
});
it('reports empty and wholly unpriced periods without a fabricated zero cost', () => {
  expect(summarizeAiUsage([],from,now).totals).toMatchObject({requests:0,estimatedCostUsd:null,inputTokens:null});
  expect(summarizeAiUsage([row({_count:{_all:1,costUsd:0},_sum:{inputTokens:0,outputTokens:null,costUsd:null}})],from,now).totals).toMatchObject({requests:1,pricedRequests:0,estimatedCostUsd:null,inputTokens:0});
});
