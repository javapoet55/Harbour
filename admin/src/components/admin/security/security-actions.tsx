'use client';

import { useId, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { UserSecurityAction } from '@/contract/security';
import { ConfirmAction, blockDurations, type ActionOutcome } from './confirm-action';

// The buttons on the Security pages. Each receives its server action from the page that renders it.

export function UserSecurityActions({ suspended, resetRequired, protectedAccount, sessions, act }: {
  suspended: boolean; resetRequired: boolean; protectedAccount: boolean; sessions: number;
  act: (action: UserSecurityAction, reason: string) => Promise<ActionOutcome>;
}) {
  return <div className="admin-security-actions">
    <ConfirmAction label="Sign out everywhere" description={`Ends ${sessions === 1 ? 'the 1 active session' : `all ${sessions} active sessions`} on every browser and phone. The person can sign in again with their password.`}
      run={(reason) => act('revoke_sessions', reason)} />
    {resetRequired
      ? <ConfirmAction label="Cancel required reset" description="Lets this account sign in with its current password again." run={(reason) => act('clear_password_reset', reason)} />
      : <ConfirmAction label="Require password reset" description="Signs the account out everywhere and refuses sign-in until the password is reset with a code emailed to the owner. Use when a password may be known to someone else."
          run={(reason) => act('require_password_reset', reason)} />}
    {suspended
      ? <ConfirmAction label="Lift suspension" description="Lets this account sign in again." run={(reason) => act('unsuspend', reason)} />
      : protectedAccount
        ? <p className="admin-security-note">Administrator accounts cannot be suspended here. Remove the address from NEXDO_ADMIN_EMAILS first.</p>
        : <ConfirmAction label="Suspend account" danger reason="required" description="Signs the account out everywhere and refuses every sign-in until the suspension is lifted. Nothing is deleted."
            run={(reason) => act('suspend', reason)} />}
  </div>;
}

export function BlockAddressButton({ address, block }: { address: string; block: (reason: string, hours: number) => Promise<ActionOutcome> }) {
  return <ConfirmAction label="Block" confirmLabel="Block address" danger reason="required" duration
    description={`Refuses sign-in, sign-up and signed-in requests from ${address}. Offices, schools and mobile carriers share addresses, so a block can lock out real customers: prefer a short one.`} run={block} />;
}

export function RemoveBlockButton({ remove }: { remove: () => Promise<ActionOutcome> }) {
  return <ConfirmAction label="Remove" confirmLabel="Remove block" reason="none" description="Requests from this address or domain are accepted again within 30 seconds." run={() => remove()} />;
}

export function AlertButtons({ status, handle }: { status: string; handle: (action: 'acknowledge' | 'resolve') => Promise<ActionOutcome> }) {
  const router = useRouter();
  const [error, setError] = useState('');
  const [pending, startTransition] = useTransition();
  const run = (action: 'acknowledge' | 'resolve') => startTransition(async () => {
    setError('');
    let result: ActionOutcome;
    try { result = await handle(action); } catch { result = { ok: false, error: 'Could not update the alert. Try again.' }; }
    if (result.ok) router.refresh(); else setError(result.error);
  });
  return <div className="admin-security-alert-buttons">
    {status === 'OPEN' && <button type="button" className="admin-security-button quiet" disabled={pending} onClick={() => run('acknowledge')}>Acknowledge</button>}
    <button type="button" className="admin-security-button" disabled={pending} onClick={() => run('resolve')}>Resolve</button>
    {error && <small className="admin-security-error" role="alert">{error}</small>}
  </div>;
}

export function AddBlockForm({ add }: { add: (kind: string, value: string, reason: string, hours: number) => Promise<ActionOutcome> }) {
  const router = useRouter();
  const id = useId();
  const [kind, setKind] = useState('ip');
  const [value, setValue] = useState('');
  const [reason, setReason] = useState('');
  const [hours, setHours] = useState(24);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [pending, startTransition] = useTransition();
  const ready = value.trim().length >= 3 && reason.trim().length >= 3;

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setMessage(null);
    startTransition(async () => {
      let result: ActionOutcome;
      try { result = await add(kind, value.trim(), reason.trim(), hours); } catch { result = { ok: false, error: 'The block could not be saved. Try again.' }; }
      if (!result.ok) { setMessage({ error: true, text: result.error }); return; }
      setValue(''); setReason('');
      setMessage({ error: false, text: 'Blocked. It takes effect on every server within 30 seconds.' });
      router.refresh();
    });
  }

  return <form className="admin-security-form" onSubmit={submit}>
    <div><label htmlFor={`${id}-kind`}>What</label>
      <select id={`${id}-kind`} value={kind} onChange={(event) => { setKind(event.currentTarget.value); setValue(''); }}><option value="ip">IP address</option><option value="email_domain">Email domain (sign-up only)</option></select></div>
    <div><label htmlFor={`${id}-value`}>{kind === 'ip' ? 'Address' : 'Domain'}</label>
      <input id={`${id}-value`} value={value} maxLength={253} onChange={(event) => setValue(event.currentTarget.value)} placeholder={kind === 'ip' ? '203.0.113.42' : 'example.com'} autoComplete="off" spellCheck={false} /></div>
    <div className="wide"><label htmlFor={`${id}-reason`}>Reason</label>
      <input id={`${id}-reason`} value={reason} maxLength={300} onChange={(event) => setReason(event.currentTarget.value)} placeholder="Saved in the admin audit trail" /></div>
    <div><label htmlFor={`${id}-hours`}>For how long</label>
      <select id={`${id}-hours`} value={hours} onChange={(event) => setHours(Number(event.currentTarget.value))}>{blockDurations.map((option) => <option key={option.hours} value={option.hours}>{option.label}</option>)}</select></div>
    <button type="submit" className="admin-security-button danger" disabled={pending || !ready}>{pending ? 'Saving…' : 'Add block'}</button>
    {message && <p className={message.error ? 'admin-security-error' : 'admin-security-saved'} role={message.error ? 'alert' : 'status'}>{message.text}</p>}
  </form>;
}
