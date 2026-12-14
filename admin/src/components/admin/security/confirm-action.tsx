'use client';

import { useId, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';

export type ActionOutcome = { ok: true } | { ok: false; error: string };
export const blockDurations = [
  { hours: 1, label: '1 hour' }, { hours: 24, label: '24 hours' }, { hours: 24 * 7, label: '7 days' }, { hours: 24 * 30, label: '30 days' }, { hours: 0, label: 'Until removed' },
];

/**
 * A button for a change that should not happen by a slip of the mouse: the first click opens a small form
 * (an optional or required reason, sometimes a duration), the second click does it. The reason is stored
 * in the audit trail. On success the page reloads its data.
 */
export function ConfirmAction({ label, confirmLabel, description, reason = 'optional', duration = false, danger = false, run }: {
  label: string;
  confirmLabel?: string;
  description: string;
  reason?: 'none' | 'optional' | 'required';
  duration?: boolean;
  danger?: boolean;
  run: (reason: string, hours: number) => Promise<ActionOutcome>;
}) {
  const router = useRouter();
  const id = useId();
  const [open, setOpen] = useState(false);
  const [why, setWhy] = useState('');
  const [hours, setHours] = useState(24);
  const [error, setError] = useState('');
  const [pending, startTransition] = useTransition();
  const tooShort = reason === 'required' && why.trim().length < 3;

  function confirm() {
    setError('');
    startTransition(async () => {
      let result: ActionOutcome;
      try { result = await run(why.trim(), hours); } catch { result = { ok: false, error: 'The change could not be saved. Try again.' }; }
      if (!result.ok) { setError(result.error); return; }
      setOpen(false); setWhy('');
      router.refresh();
    });
  }

  if (!open) return <button type="button" className={`admin-security-button${danger ? ' danger' : ''}`} onClick={() => setOpen(true)}>{label}</button>;
  return <div className="admin-security-confirm" role="group" aria-label={label}>
    <p>{description}</p>
    {reason !== 'none' && <><label htmlFor={`${id}-reason`}>Reason{reason === 'required' ? '' : ' (optional)'}</label>
      <input id={`${id}-reason`} value={why} maxLength={300} onChange={(event) => setWhy(event.currentTarget.value)} placeholder="Saved in the admin audit trail" /></>}
    {duration && <><label htmlFor={`${id}-hours`}>For how long</label>
      <select id={`${id}-hours`} value={hours} onChange={(event) => setHours(Number(event.currentTarget.value))}>{blockDurations.map((option) => <option key={option.hours} value={option.hours}>{option.label}</option>)}</select></>}
    {error && <p className="admin-security-error" role="alert">{error}</p>}
    <div>
      <button type="button" className={`admin-security-button${danger ? ' danger' : ''}`} disabled={pending || tooShort} onClick={confirm}>{pending ? 'Saving…' : confirmLabel ?? label}</button>
      <button type="button" className="admin-security-button quiet" disabled={pending} onClick={() => { setOpen(false); setError(''); }}>Cancel</button>
    </div>
  </div>;
}
