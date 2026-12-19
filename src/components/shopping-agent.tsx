'use client';
import Link from 'next/link';
import { scheduleFetch } from '@/lib/schedule-fetch';
import { useRef, useState } from 'react';
import type { snapshot, preview } from '@/server/shopping-agent/service';
import './tasks-screen.css';
import './shopping-agent.css';

type Status = Awaited<ReturnType<typeof snapshot>>;
type Review = Awaited<ReturnType<typeof preview>>;
async function command(operation: string, input: object) {
  const request = operation === 'schedule' ? scheduleFetch : fetch;
  const res = await request('/api/shopping-agent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ operation, input }),
  });
  const value = await res.json();
  if (!res.ok) throw Error(value.error || 'Request failed. Refresh and try again.');
  return value;
}
export function ShoppingAgent({ initial, initialZone }: { initial: Status | null; initialZone: string }) {
  const [data, setData] = useState<Status | null>(initial),
    [review, setReview] = useState<Review | null>(null);
  const [store, setStore] = useState(''),
    [channel, setChannel] = useState(''),
    [repeat, setRepeat] = useState('');
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const running = useRef(false);
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const listId = data?.listId;
  const [zone, setZone] = useState(initialZone);
  const [notice, setNotice] = useState('');
  async function refresh(id = listId) {
    if (!id) return;
    const res = await fetch('/api/shopping-agent?list=' + encodeURIComponent(id), { cache: 'no-store' });
    const next = await res.json();
    if (!res.ok) throw Error(next.error || 'Could not load shopping trip.');
    setData(next);
    setNeedsRefresh(false);
    setReview(null);
  }
  async function run(action: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed.');
    } finally {
      running.current = false;
      setBusy(false);
    }
  }
  const [custom, setManual] = useState(false);
  const manual = custom || !data?.contacts.length;
  const [recipient, setRecipient] = useState('');
  const contact = data?.contacts.find((c) => c.store === store);
  const account = data?.accounts.find((a) => a.connectionKey === channel);
  const choice = {
    listId,
    store,
    ...(manual ? { customRecipient: recipient.trim() } : {}),
    provider: channel === 'sms' ? 'sms' : account?.provider,
    connectionKey: channel,
  };
  const when = (value: Date | string) =>
    new Date(value).toLocaleString(undefined, { timeZone: data?.timeZone, timeZoneName: 'short' });
  return (
    <main className="nx-tasks shopping-agent">
      <h1>Shopping List Agent</h1>
      <h2>Weekly Grocery Shopping</h2>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {!listId ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            void run(async () => {
              const result = await command('schedule', {
                date: f.get('date'),
                time: f.get('time'),
                timeZone: zone,
                groceries: f.get('groceries'),
                recurrence: repeat,
                count: repeat === 'once' ? 1 : Number(f.get('count')),
              });
              setNotice(result.message);
              await refresh(result.ids[0]);
              history.replaceState(null, '', '/shopping/agent?list=' + result.ids[0]);
            });
          }}
        >
          <fieldset disabled={busy} className="agent-fields">
            <label>
              Groceries, one per line
              <textarea className="nx-field" name="groceries" required maxLength={4000} />
            </label>
            <label>
              Shopping date
              <input className="nx-field" type="date" name="date" required />
            </label>
            <label>
              Shopping time
              <input className="nx-field" type="time" name="time" required />
            </label>
            <label>
              Time zone
              <input className="nx-field" value={zone} onChange={(e) => setZone(e.target.value)} required />
            </label>
            <label>
              Repeat
              <select
                className="nx-field"
                required
                value={repeat}
                onChange={(e) => setRepeat(e.target.value)}
              >
                <option value="">Choose recurrence</option>
                <option value="once">Once</option>
                <option value="weekly">Weekly</option>
              </select>
            </label>
            {repeat === 'weekly' && (
              <label>
                Number of weekly trips (up to 12)
                <input className="nx-field" name="count" type="number" min={2} max={12} required />
              </label>
            )}
            <button className="nx-outline-button">Create list, task and calendar event</button>
          </fieldset>
        </form>
      ) : data ? (
        <section>
          <p>{when(data.startAt)}</p>
          <ul>
            {data.items.map((i, index) => (
              <li key={index}>{[i.quantity, i.size, i.brand, i.name].filter(Boolean).join(' ')}</li>
            ))}
          </ul>
          <Link href={'/shopping/' + listId}>Edit shopping list</Link>
          {data.storeName && (
            <details>
              <summary>Last submission to {data.storeName}</summary>
              <p>
                {data.channel} · From {data.sender} to {data.recipient}
              </p>
              <pre>{data.sentItems}</pre>
            </details>
          )}
          <p role="status">
            {data.response === 'READY'
              ? 'Store confirmed ready for pickup.'
              : data.response === 'CONFIRMED'
                ? 'Store confirmed pickup.'
                : data.submission === 'ACCEPTED'
                  ? 'Provider accepted the request. Waiting for store confirmation.'
                  : data.submission === 'SENDING' || data.submission === 'UNCERTAIN'
                    ? 'Submission is pending or unverified. Check with the store before taking further action.'
                    : data.submission === 'FAILED'
                      ? 'Provider rejected the request. Review again to retry.'
                      : 'Awaiting your review.'}
          </p>
          {data.overdue && <p>No response after 24 hours. Contact the store directly.</p>}
          <button className="nx-outline-button" disabled={busy} onClick={() => void run(refresh)}>
            Refresh status
          </button>
          {data.pickupAt && (
            <p>
              Store pickup time: {when(data.pickupAt)}{' '}
              {Number(new Date(data.startAt)) !== Number(new Date(data.pickupAt)) && (
                <button
                  className="nx-outline-button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const result = await command('pickup', {
                        listId,
                        pickup: data.pickupAt,
                        version: data.eventVersion,
                        taskVersion: data.taskVersion,
                        approved: true,
                      });
                      setNotice(result.message);
                      await refresh();
                    })
                  }
                >
                  Approve moving task and calendar event to pickup time
                </button>
              )}
            </p>
          )}
          {needsRefresh && <p role="alert">Submission status must be refreshed before another review. If the outcome is unknown, contact the store directly.</p>}
          {!needsRefresh && ['DRAFT', 'FAILED'].includes(data.submission) && (
            <fieldset disabled={busy} className="agent-fields">
              <label>
                Store contact
                <select className="nx-field" value={manual ? 'manual' : 'directory'}
                  onChange={(e) => {
                    setManual(e.target.value === 'manual');
                    setStore(''); setRecipient(''); setChannel(''); setReview(null);
                  }}>
                  {data.contacts.length > 0 && <option value="directory">Verified directory</option>}
                  <option value="manual">Enter a new contact</option>
                </select>
              </label>
              {manual ? (
                <label>Store name
                  <input className="nx-field" value={store} maxLength={100}
                    onChange={(e) => { setStore(e.target.value); setReview(null); }} />
                </label>
              ) : <label>
                Verified store contact
                <select
                  className="nx-field"
                  value={store}
                  onChange={(e) => {
                    setStore(e.target.value);
                    setChannel('');
                    setReview(null);
                  }}
                >
                  <option value="">Select store</option>
                  {data.contacts.map((c) => (
                    <option key={c.store}>{c.store}</option>
                  ))}
                </select>
              </label>}
              <label>
                Send via
                <select
                  className="nx-field"
                  value={channel}
                  onChange={(e) => {
                    setChannel(e.target.value); setRecipient('');
                    setReview(null);
                  }}
                >
                  <option value="">Select sender</option>
                  {(manual || contact?.email) &&
                    data.accounts.map((a) => (
                      <option key={a.connectionKey} value={a.connectionKey}>
                        {a.email}{!manual && contact && ' → ' + contact.email}
                      </option>
                    ))}
                  {(manual || contact?.sms) && data.sms && <option value="sms">{manual ? 'SMS' : 'SMS to ' + contact?.sms}</option>}
                </select>
              </label>
              {manual && channel && (
                <label>{channel === 'sms' ? 'Store phone with country code' : 'Store email'}
                  <input className="nx-field" type={channel === 'sms' ? 'tel' : 'email'} value={recipient}
                    maxLength={channel === 'sms' ? 16 : 254} placeholder={channel === 'sms' ? '+14155550123' : 'orders@store.com'}
                    onChange={(e) => { setRecipient(e.target.value); setReview(null); }} />
                </label>
              )}
              {(manual || contact?.email) && !data.accounts.length && (
                <p><a className="underline" href={'/execution-center/email?list=' + listId}>Connect Gmail or Outlook</a> to send by email.</p>
              )}
              <button
                className="nx-outline-button"
                disabled={!channel || !store.trim() || (manual && !recipient.trim())}
                onClick={() => void run(async () => setReview(await command('preview', choice)))}
              >
                Review exact message
              </button>
              {review && (
                <>
                  {manual && <p>Unverified contact. Check the destination carefully. Anyone with this link can confirm pickup.</p>}
                  <p>
                    From {review.sender}
                    <br />
                    To {review.recipient}
                  </p>
                  {channel !== 'sms' && <strong>{review.subject}</strong>}
                  <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{review.body}</pre>
                  <button
                    className="nx-outline-button"
                    onClick={() =>
                      void run(async () => {
                        setReview(null);
                        setNeedsRefresh(true);
                        await command('send', {
                          ...choice,
                          hash: review.hash,
                          token: review.token,
                          approved: true,
                        });
                        setReview(null);
                        await refresh();
                      })
                    }
                  >
                    Approve and send to {manual ? review.recipient : store}
                  </button>
                </>
              )}
            </fieldset>
          )}
        </section>
      ) : (
        <p>Loading trip…</p>
      )}
    </main>
  );
}
