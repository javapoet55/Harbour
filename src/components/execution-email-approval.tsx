'use client';
import { useRef, useState } from 'react';

type Draft = {
  taskId: string;
  id: string;
  revision: string;
  recipient: string;
  subject: string;
  body: string;
};
type Account = { provider: string; email: string; connectionKey: string };
export function EmailApproval({
  draft,
  accounts,
}: {
  draft: Draft;
  accounts: Account[];
}) {
  const [key, setKey] = useState('');
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  const [reviewing, setReviewing] = useState(false);
  const [message, setMessage] = useState('');
  const started = useRef(false);
  const account = accounts.find((a) => a.connectionKey === key);
  async function submit() {
    if (!account || !reviewing || started.current) return;
    started.current = true;
    setMessage('Submitting…');
    try {
      const response = await fetch('/api/execute-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          operation: 'send',
          input: {
            taskId: draft.taskId,
            draftId: draft.id,
            revision: draft.revision,
            provider: account.provider,
            connectionKey: key,
            sender: account.email,
            recipient: draft.recipient,
            subject,
            body,
            approved: true,
          },
        }),
      });
      const result = await response.json();
      setMessage(
        result.message ||
          result.error ||
          'Check execution history for the current status.',
      );
    } catch {
      setMessage(
        'Submission outcome unknown. Check execution history and Sent mail.',
      );
    }
  }
  if (message) return <div role="status"><p>{message}</p><p>Before another attempt, refresh the latest server status. If the outcome is unknown, check Sent mail; never resend automatically.</p><button className="underline" onClick={() => window.location.reload()}>Refresh status and review</button></div>;
  if (!accounts.length)
    return <p>Connect a sending account in the NexDo mobile email review.</p>;
  return (
    <div className="my-4 grid max-w-2xl gap-3">
      <label>
        From{' '}
        <select
          disabled={reviewing}
          value={key}
          onChange={(e) => setKey(e.target.value)}
        >
          <option value="">Choose sending account</option>
          {accounts.map((a) => (
            <option key={a.connectionKey} value={a.connectionKey}>
              {a.email} ({a.provider})
            </option>
          ))}
        </select>
      </label>
      <p>To {draft.recipient}</p>
      <label>
        Subject{' '}
        <input
          className="w-full border p-2"
          readOnly={reviewing}
          maxLength={160}
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
        />
      </label>
      <label>
        Message{' '}
        <textarea
          className="w-full border p-2"
          rows={8}
          readOnly={reviewing}
          maxLength={10000}
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </label>
      {reviewing ? (
        <>
          <button onClick={() => setReviewing(false)}>Back to editing</button>
          <button className="harbor-btn" onClick={submit}>
            Approve and send this email
          </button>
        </>
      ) : (
        <button
          className="harbor-btn"
          disabled={!account || !subject.trim() || !body.trim()}
          onClick={() => setReviewing(true)}
        >
          Review final message
        </button>
      )}
    </div>
  );
}
