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
export type ExecutionPage = {
  counts: Record<Category, number>;
  items: Execution[];
  nextCursor: string | null;
};
