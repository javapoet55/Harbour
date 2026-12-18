import { useState } from 'react';
import { Plus, Play } from 'lucide-react';
import { type DiscoveryData, topics } from '@/lib/listen-discovery';
import { isCustom, labelOf } from '@/lib/custom-interests';
import { personalized, readCode, shareCode, slots, type Profile } from '@/lib/radio-plan';
import { post, share } from '@/lib/radio-ui';
import { useStudio } from '@/lib/use-studio';
import type { Reader } from '@/lib/use-reader';
import { send, StudioPanel } from './studio';

type Station = { kind: 'station'; key: string; profile: Profile };
async function stations() {
  const { entries } = await post<{ entries: (Station | { kind: string })[] }>({ action: 'list' });
  return entries.filter((entry): entry is Station => entry.kind === 'station');
}

function Editor({
  data,
  original,
  cancel,
  saved,
}: {
  data: DiscoveryData;
  original?: Station;
  cancel: () => void;
  saved: (entries: Station[], key: string) => void;
}) {
  const s = useStudio({ ...data, radioProfile: original?.profile ?? data.radioProfile }, send, true);
  const [name, rename] = useState(original?.key ?? '');
  const [code, paste] = useState('');
  const [error, fail] = useState('');
  const key = name.trim();
  function save() {
    if (!key || !s.valid || s.busy) return;
    fail('');
    void s.submit(
      'save',
      async (profile) => {
        const entries = await stations();
        if (entries.some((e) => e.key === key) && !confirm('Replace “' + key + '”?')) return '';
        await post({ action: 'saveStation', name: key, profile });
        saved([{ kind: 'station', key, profile }, ...entries.filter((e) => e.key !== key)], key);
        return key;
      },
      s.profile,
    );
  }
  return (
    <div className="station-editor mix-setup">
      <label>
        Station name
        <input
          maxLength={80}
          disabled={s.busy}
          value={name}
          placeholder="e.g. Weekend science"
          onChange={(event) => rename(event.target.value)}
        />
      </label>
      <p>
        {original
          ? 'Save under a new name to keep both stations.'
          : 'Start with your listening preferences or choose new ones. Your Daily Mix stays unchanged.'}
      </p>
      <StudioPanel
        station
        customTopics={[...new Set([...data.interests, ...s.draft.topics].filter(isCustom))]}
        s={s}
        summary=""
      />
      <div className="air-row">
        {(['Everyday', 'Driving', 'Workout'] as const).map((mode) => (
          <button key={mode} disabled={s.busy} aria-pressed={s.mode === mode} onClick={() => s.setMode(mode)}>
            {mode}
          </button>
        ))}
      </div>
      <details>
        <summary>Import station code</summary>
        <textarea
          aria-label="Station code"
          value={code}
          disabled={s.busy}
          maxLength={2400}
          onChange={(e) => paste(e.target.value)}
        />
        <button
          disabled={s.busy || !code.trim()}
          onClick={() => {
            try {
              s.update(readCode(code, s.draft));
              s.show(true);
              s.write('');
              fail('');
            } catch {
              fail('Invalid station code.');
            }
          }}
        >
          Review imported station
        </button>
      </details>
      {(s.error || error) && <p role="alert">{s.error || error}</p>}
      <div className="air-row">
        <button className="nd-primary" onClick={save} disabled={s.busy || !key || !s.valid}>
          {s.busy ? 'Working…' : 'Save as station'}
        </button>
        <button disabled={s.busy} onClick={cancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

export function PersonalStations({ owner, reader }: { owner: string; reader: Reader }) {
  const [entries, list] = useState<Station[]>();
  const [editor, edit] = useState<{ data: DiscoveryData; original?: Station }>();
  const [busy, wait] = useState(false);
  const [error, fail] = useState('');
  const [notice, notify] = useState('');
  async function run(action: () => Promise<void>) {
    if (busy) return;
    wait(true);
    notify('');
    fail('');
    try {
      await action();
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Please try again.');
    } finally {
      wait(false);
    }
  }
  async function discovery() {
    const response = await fetch('/api/listen/discovery', { cache: 'no-store' });
    if (!response.ok) throw Error('Could not load your interests. Try again.');
    const data: DiscoveryData = await response.json();
    if (data.owner !== owner) throw Error('Account changed. Reload Listen.');
    return data;
  }
  function play({ key, profile }: Station) {
    return run(async () => {
      const data = await discovery();
      const pool = personalized(data, profile)
        .map((row) => row.item)
        .filter((item) => !item.aiRestricted && item.category !== 'india')
        .slice(0, profile.limit || 30);
      const minutes = profile.minutes;
      const plan = minutes ? slots(pool, minutes * 60, 'article', reader.rate, minutes) : [];
      const items = minutes
        ? plan.map((slot) => slot.item)
        : pool.slice(0, profile.limit || profile.count || 5);
      if (!items.length)
        throw Error('No playable stories for this station yet. Edit its topics or try again later.');
      reader.broadcast({
        channelId: 'personal:' + key,
        mode:
          profile.mode === 'Driving'
            ? 'Driving'
            : (profile.mode === 'Workout' ? 'Workout · ' : 'My station · ') + key,
        owner,
        items,
        index: 0,
        format: 'article',
        budget: minutes
          ? { minutes, pool, end: Date.now() + minutes * 60000, seconds: plan.map((slot) => slot.seconds) }
          : undefined,
        remember: () => {},
      });
      requestAnimationFrame(() =>
        document.querySelector('.nl .air-player')?.scrollIntoView({ block: 'nearest' }),
      );
    });
  }
  return (
    <section className="nd personal-stations" aria-label="Personal stations">
      {!editor && (
        <div className="air-row">
          <button
            aria-expanded={!!entries}
            disabled={busy}
            onClick={() => run(async () => list(entries ? undefined : await stations()))}
          >
            My stations
          </button>
          <button
            className="nd-primary"
            disabled={busy}
            onClick={() => run(async () => edit({ data: await discovery() }))}
          >
            <Plus size={17} />
            Create station
          </button>
        </div>
      )}
      {busy && <p role="status">Loading…</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {editor ? (
        <Editor
          {...editor}
          cancel={() => edit(undefined)}
          saved={(rows, key) => {
            list(rows);
            edit(undefined);
            notify('Saved “' + key + '” in My stations.');
          }}
        />
      ) : (
        entries && (
          <>
            {!entries.length && <p>Create a station to see it here.</p>}
            {entries.map((entry) => (
              <div className="personal-row" key={entry.key}>
                <div>
                  <strong>{entry.key}</strong>
                  <p>
                    {entry.profile.focus ||
                      entry.profile.topics
                        .map((id) => (isCustom(id) ? labelOf(id) : topics.find((t) => t.id === id)?.label))
                        .join(', ')}
                  </p>
                </div>
                <div className="air-row">
                  <button disabled={busy} aria-label={'Play ' + entry.key} onClick={() => play(entry)}>
                    <Play size={16} />
                    Play
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => run(async () => edit({ data: await discovery(), original: entry }))}
                  >
                    Edit
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => {
                      if (
                        confirm(
                          'Copy a code with topics, focus, sources, language, duration and story limit? Check for private details first.',
                        )
                      )
                        void run(async () => notify(await share(shareCode(entry.profile))));
                    }}
                  >
                    Share code
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => {
                      if (confirm('Remove “' + entry.key + '” from My stations?'))
                        void run(async () => {
                          await post({ action: 'delete', kind: 'station', key: entry.key });
                          list(entries.filter((e) => e.key !== entry.key));
                          notify('Station removed.');
                        });
                    }}
                  >
                    Remove
                  </button>
                </div>
              </div>
            ))}
          </>
        )
      )}
    </section>
  );
}
