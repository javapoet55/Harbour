import type { AiUsageSummary } from './ai-usage-summary';

export const categories = {
  approval: 'Awaiting approval',
  waiting: 'In progress / waiting',
  completed: 'Completed / verified',
  attention: 'Needs attention',
  cancelled: 'Cancelled',
} as const;
export type Category = keyof typeof categories;
export const agents = {
  email: 'Email Execute',
  shopping: 'Shopping',
  research: 'Task research',
  assistant: 'Ask NexDo',
  listen: 'Listen',
} as const;
export type Agent = keyof typeof agents;
export type ResearchAction = 'pause' | 'resume' | 'retry' | 'cancel';
export type ActivityUsage = {
  since: string;
  requests: number;
  tokens: number;
  estimatedUsd: number | null;
  priced: number;
};
export type Execution = {
  id: string;
  agent: Agent;
  control?: { version: number; actions: ResearchAction[] };
  taskId: string;
  title: string;
  taskAvailable: boolean;
  submission: string;
  response: string | null;
  createdAt: string;
  submittedAt: string | null;
  category: Category;
  detail: string;
  reviewUrl: string | null;
};
export type AnalyticsDays = 7 | 30 | 90;
export type ExecutionMetrics = {
  total: number;
  counts: Record<Category, number>;
  providerAccepted: number;
  storeConfirmed: number;
  storeReady: number;
  rejected: number;
  uncertain: number;
};
export type ExecutionAnalytics = {
  days: AnalyticsDays;
  from: string;
  asOf: string;
  totals: ExecutionMetrics;
  agents: Record<'email' | 'shopping', ExecutionMetrics>;
};
export type ExecutionPage = {
  counts: Record<Category, number>;
  items: Execution[];
  nextCursor: string | null;
  analytics?: ExecutionAnalytics;
  aiUsage?: AiUsageSummary | null;
};
