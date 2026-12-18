import { useQuery } from '@tanstack/react-query';
import { router, useIsFocused } from 'expo-router';
import { AppState, Pressable } from 'react-native';
import { useEffect, useState } from 'react';
import { getApi } from '../api';
import { useSession } from '../store/session';
import { Text } from './Text';

export const filters = {
  approval: 'Awaiting approval',
  waiting: 'In progress / waiting',
  completed: 'Completed / verified',
  attention: 'Needs attention',
  cancelled: 'Cancelled',
};
export type Category = keyof typeof filters;
export type AnalyticsDays = 7 | 30 | 90;
type Metrics = { total: number; counts: Record<Category, number>; providerAccepted: number; storeConfirmed: number; storeReady: number; rejected: number; uncertain: number };
export type ExecutionAnalytics = {days: AnalyticsDays; from: string; asOf: string; totals: Metrics; agents: {email: Metrics; shopping: Metrics}};
type UsageMetrics = {requests:number;pricedRequests:number;nonSuccessfulRequests:number;inputTokens:number|null;outputTokens:number|null;estimatedCostUsd:number|null};
export type AiUsageSummary = {from:string;asOf:string;totals:UsageMetrics;groups:(UsageMetrics & {feature:string;operation:string;model:string})[]};
type Page = {
  counts: Record<Category, number>;
  items: {
    id: string;
    taskId: string;
    taskAvailable: boolean;
    agent: string;
    title: string;
    detail: string;
    category: Category;
    createdAt: string;
    reviewUrl: string | null;
  }[];
  nextCursor: string | null;
  analytics?: ExecutionAnalytics;
  aiUsage?: AiUsageSummary | null;
};
export function useExecutions(category = '', cursor = '', limit = 25, analyticsDays?: AnalyticsDays) {
  const owner = useSession((s) => s.profile?.id);
  const focused = useIsFocused();
  const [active, setActive] = useState(() => AppState.currentState !== 'background' && AppState.currentState !== 'inactive');
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => setActive(state === 'active'));
    return () => subscription.remove();
  }, []);
  const visible = active && focused;
  const params = new URLSearchParams({ limit: String(limit) });
  if (analyticsDays) params.set('analyticsDays', String(analyticsDays));
  if (category) params.set('category', category);
  if (cursor) params.set('cursor', cursor);
  return useQuery({
    queryKey: ['executions', owner, category, cursor, limit, ...(analyticsDays ? [analyticsDays] : [])],
    enabled: !!owner && visible,
    refetchInterval: visible ? 15000 : false,
    refetchIntervalInBackground: false,
    staleTime: 0,
    retry: 1,
    queryFn: () => getApi().get<Page>('/api/execution-center?' + params),
  });
}
export function ExecutionSummary() {
  const { data, isError } = useExecutions('', '', 1);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push('/execution-center')}
      style={{ padding: 12 }}
    >
      <Text variant="title">NexDo Execute ›</Text>
      <Text>
        {isError
          ? 'Execution history unavailable'
          : data
            ? data.counts.approval +
              ' awaiting approval · ' +
              data.counts.waiting +
              ' waiting · ' +
              data.counts.attention +
              ' need attention'
            : 'Loading executions…'}
      </Text>
    </Pressable>
  );
}
