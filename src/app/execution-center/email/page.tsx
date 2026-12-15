import { notFound, redirect } from 'next/navigation';
import { Authed } from '@/components/authed';
import { EmailApproval } from '@/components/execution-email-approval';
import { currentUser } from '@/server/auth';
import { emailSnapshot } from '@/server/execute-email/service';
import { enabled } from '@/server/execute-email/provider';

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ task?: string }>;
}) {
  const user = await currentUser();
  if (!user) redirect('/login');
  const { task } = await searchParams;
  if (
    !enabled() ||
    !task ||
    task.length > 100 ||
    task.startsWith('shopping-task-')
  )
    notFound();
  const snapshot = await emailSnapshot(user.id, task).catch((e) => {
    if (e instanceof Error && e.message === 'NOT_FOUND') notFound();
    throw e;
  });
  const draft = snapshot.draft;
  const accounts = snapshot.accounts.filter((a) =>
    snapshot.providers.some((p) => p.provider === a.provider && p.configured),
  );
  return (
    <Authed>
      <h1 className="text-2xl font-semibold">Review email</h1>
      {draft && ['READY', 'FAILED'].includes(draft.status) ? (
        <EmailApproval
          key={draft.revision}
          draft={{
            taskId: task,
            id: draft.id,
            revision: draft.revision,
            recipient: draft.recipient,
            subject: draft.subject,
            body: draft.body,
          }}
          accounts={accounts}
        />
      ) : (
        <p>This draft is unavailable for submission.</p>
      )}
      <a className="underline" href="/execution-center">
        Return to AI Execution Center
      </a>
    </Authed>
  );
}
