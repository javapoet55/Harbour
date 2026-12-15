export const categories = {
  approval: 'Awaiting approval',
  waiting: 'In progress / waiting',
  completed: 'Completed / verified',
  attention: 'Needs attention',
  cancelled: 'Cancelled',
} as const;
export type Category = keyof typeof categories;
export type Execution = {
  id: string;
  agent: 'email' | 'shopping';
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
