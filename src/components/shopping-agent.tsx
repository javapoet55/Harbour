'use client';
import Link from 'next/link';
import { scheduleFetch } from '@/lib/schedule-fetch';
import { useState } from 'react';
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
  const [storeLink, setStoreLink] = useState('');
  const listId = data?.listId;
  const [zone, setZone] = useState(initialZone);
  const [notice, setNotice] = useState('');
  async function refresh(id = listId) {
    if (!id) return;
    const res = await fetch('/api/shopping-agent?list=' + encodeURIComponent(id), { cache: 'no-store' });
    const next = await res.json();
    if (!res.ok) throw Error(next.error || 'Could not load shopping trip.');
    setData(next);
  }
  async function run(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Request failed.');
    } finally {
      setBusy(false);
    }
  }
  const contact = data?.contacts.find((c) => c.store === store);
  const account = data?.accounts.find((a) => a.connectionKey === channel);
  const choice = {
    listId,
    store,
    provider: channel === 'simulation' ? 'simulation' : channel === 'sms' ? 'sms' : account?.provider,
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
          {data.simulation && <p>Staging simulation. The store receives no email or SMS.</p>}
          {storeLink && (
            <a href={storeLink} target="_blank" rel="noreferrer">
              Open simulated store to confirm pickup or mark ready
            </a>
          )}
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
                  ? data.channel === 'simulation'
                    ? 'Simulator accepted the request. Waiting for store confirmation.'
                    : 'Provider accepted the request. Waiting for store confirmation.'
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
          {['DRAFT', 'FAILED'].includes(data.submission) && (
            <fieldset disabled={busy} className="agent-fields">
              <label>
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
              </label>
              <label>
                Send via
                <select
                  className="nx-field"
                  value={channel}
                  onChange={(e) => {
                    setChannel(e.target.value);
                    setReview(null);
                  }}
                >
                  <option value="">Select sender</option>
                  {data.simulation && contact && <option value="simulation">Staging store simulator</option>}
                  {!data.simulation &&
                    contact?.email &&
                    data.accounts.map((a) => (
                      <option key={a.connectionKey} value={a.connectionKey}>
                        {a.email} → {contact.email}
                      </option>
                    ))}
                  {contact?.sms && data.sms && <option value="sms">SMS to {contact.sms}</option>}
                </select>
              </label>
              {!data.contacts.length && <p>No verified store contacts have been configured.</p>}
              {!data.simulation && contact?.email && !data.accounts.length && (
                <p>Connect Gmail or Outlook in NexDo Execute on your mobile device to use email.</p>
              )}
              <button
                className="nx-outline-button"
                disabled={!channel}
                onClick={() => void run(async () => setReview(await command('preview', choice)))}
              >
                Review exact message
              </button>
              {review && (
                <>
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
                        await command('send', {
                          ...choice,
                          hash: review.hash,
                          token: review.token,
                          approved: true,
                        });
                        if (channel === 'simulation')
                          setStoreLink('/api/shopping-agent/store#' + review.token);
                        setReview(null);
                        await refresh();
                      })
                    }
                  >
                    Approve and send to {store}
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
