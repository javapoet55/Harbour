'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { EmailApproval } from './execution-email-approval';

type Draft = {
  taskId: string; id: string; revision: string; recipient: string; recipientName: string;
  subject: string; body: string; status: string;
};
type Props = {
  task?: string; list?: string; tasks: { id: string; title: string }[];
  providers: { provider: string; configured: boolean }[];
  accounts: { provider: string; email: string; connectionKey: string }[];
  initial: Draft | null;
};

const field = 'mt-1 w-full rounded-lg border bg-transparent p-2';
export function EmailComposer({ task, list, tasks, providers, accounts, initial }: Props) {
  const router = useRouter();
  const [draft, setDraft] = useState(initial);
  const [editing, setEditing] = useState(!initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const available = accounts.filter(a => providers.some(p => p.provider === a.provider && p.configured));

  async function command(operation: string, fields: object) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/execute-email', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ operation, ...fields }),
      });
      const result = await res.json();
      if (!res.ok) throw Error(result.error || 'Please try again.');
      if (operation === 'connect') return window.location.assign(result.url);
      if (operation === 'disconnect') return window.location.reload();
      setDraft(result.draft);
      setEditing(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed. Try again.');
    } finally { setBusy(false); }
  }

  return (
    <fieldset disabled={busy} className="grid min-w-0 gap-4">
      <legend className="mb-2 font-semibold">Sending accounts</legend>
      {providers.map(({ provider, configured }) => {
        const account = accounts.find(a => a.provider === provider);
        const name = provider === 'gmail' ? 'Gmail' : 'Outlook';
        return <div key={provider} className="flex flex-wrap items-center gap-3 rounded-xl border p-3">
          <span className="mr-auto break-all">{name} {account?.email}</span>
          {configured ? <button className="underline" onClick={() => void command('connect', {
            provider, web: { task, list },
          })}>{account ? 'Reconnect' : 'Connect'} {name}</button> : <span>Unavailable</span>}
          {account && <button className="underline" onClick={() => {
            if (window.confirm('Disconnect ' + account.email + ' from NexDo?'))
              void command('disconnect', { provider });
          }}>Disconnect</button>}
        </div>;
      })}
      {error && <p role="alert">{error}</p>}
      {busy && <p role="status">Working…</p>}
      <label>Task
        <select className={field} value={task || ''} onChange={e => {
          const params = new URLSearchParams();
          if (e.target.value) params.set('task', e.target.value);
          if (list) params.set('list', list);
          router.push('/execution-center/email?' + params);
        }}>
          <option value="">Choose an open task</option>
          {tasks.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
        </select>
      </label>
      {!tasks.length && <p>Create a task first to draft an email.</p>}
      {task && (draft && !['READY', 'FAILED'].includes(draft.status) ?
        <p role="status">Submission status: {draft.status}. Check Sent mail before taking further action.</p>
        : editing ? (
          <form className="grid gap-3" onSubmit={e => {
            e.preventDefault();
            const form = new FormData(e.currentTarget);
            void command('generate', { input: { taskId: task, recipient: form.get('recipient'),
              recipientName: form.get('recipientName'), instructions: form.get('instructions') } });
          }}>
            <label>Recipient name<input className={field} name="recipientName" required maxLength={100}
              defaultValue={draft?.recipientName} /></label>
            <label>Recipient email<input className={field} type="email" name="recipient" required
              maxLength={254} defaultValue={draft?.recipient} /></label>
            <label>Instructions (optional)<textarea className={field} name="instructions" rows={3}
              maxLength={2000} placeholder="Ask for a meeting next week. Keep it brief." /></label>
            <p className="text-sm">AI uses the task title, notes, names and instructions. You’ll review the message before sending.</p>
            <button className="harbor-btn" type="submit">{draft ? 'Replace draft with AI' : 'Generate AI draft'}</button>
            {draft && <button type="button" onClick={() => setEditing(false)}>Keep existing draft</button>}
          </form>
        ) : draft && (
          <div>
            <button className="underline" onClick={() => setEditing(true)}>Change recipient or regenerate draft</button>
            <EmailApproval key={draft.revision} draft={draft} accounts={available} />
          </div>
        ))}
    </fieldset>
  );
}
