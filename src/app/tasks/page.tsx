import { Authed } from '@/components/authed';
import { TasksScreen } from '@/components/tasks-screen';

export default async function TasksPage({searchParams}: {searchParams: Promise<{task?: string}>}) {
  const {task} = await searchParams;
  return (
    <Authed>
      <TasksScreen key={task} initialTaskId={task} />
    </Authed>
  );
}
