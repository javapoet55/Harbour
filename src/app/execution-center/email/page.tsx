import { notFound, redirect } from 'next/navigation';
import { Authed } from '@/components/authed';
import { EmailComposer } from '@/components/email-composer';
import { currentUser } from '@/server/auth';
import { prisma } from '@/server/db';
import { emailSnapshot } from '@/server/execute-email/service';
import { enabled } from '@/server/execute-email/provider';

type Params = { task?: string; list?: string; connection?: string };

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  if (!enabled()) notFound();
  const user = await currentUser();
  if (!user) redirect('/login');
  const { task, list, connection } = await searchParams;
  if (task && (typeof task !== 'string' || task.length > 100 || task.startsWith('shopping-task-'))) notFound();
  const tasks = await prisma.task.findMany({
    where: { userId: user.id, deletedAt: null, status: { notIn: ['COMPLETED', 'CANCELLED'] },
      NOT: { id: { startsWith: 'shopping-task-' } } },
    select: { id: true, title: true }, orderBy: { updatedAt: 'desc' },
  });
  if (task && !tasks.some(t => t.id === task)) notFound();
  const snapshot = await emailSnapshot(user.id, task);
  const draft = snapshot.draft;
  const trip = list && /^[a-f0-9]{64}$/.test(list) ? list : undefined;
  return (
    <Authed>
      <main className="mx-auto grid w-full max-w-2xl gap-5 p-4">
        <h1 className="text-2xl font-semibold">Email agent</h1>
        {connection === 'error' && <p role="alert">Connection canceled or expired. Try again in this browser.</p>}
        {connection === 'connected' && <p role="status">Sending account connected.</p>}
        {trip && <a className="underline" href={'/shopping/agent?list=' + trip}>Return to shopping trip</a>}
        <EmailComposer key={task || 'accounts'} task={task} list={trip} tasks={tasks}
          providers={snapshot.providers} accounts={snapshot.accounts}
          initial={draft && { taskId: draft.taskId, id: draft.id, revision: draft.revision,
            recipient: draft.recipient, recipientName: draft.recipientName, subject: draft.subject,
            body: draft.body, status: draft.status }} />
        <a className="underline" href="/execution-center">Return to AI Execution Center</a>
      </main>
    </Authed>
  );
}
