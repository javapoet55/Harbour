import { useState } from 'react';
import type { useRadio } from './use-radio';
import type { Reader } from './use-reader';
import { shareCode, readCode, type Profile } from './radio-plan';
import { Action, Entry, Link, Label, Panel, Row, approve, post, share } from './radio-ui';
type Saved =
  | { kind: 'station'; key: string; profile: Profile }
  | { kind: 'vault'; key: string; note: string; title: string; url: string; publisher: string }
  | { kind: 'vote'; key: string; title: string; direction: string };
type Change = { id: string; label: string; previous?: string };
type Insight = { text: string; language: string; sources: { publisher: string; url: string }[] };
function useRequest() {
  const [busy, set] = useState(false),
    [status, note] = useState('');
  async function run(fn: () => Promise<string>) {
    if (busy) return;
    note('');
    set(true);
    try {
      note(await fn());
    } catch (e) {
      note(e instanceof Error ? e.message : 'Please try again.');
    } finally {
      set(false);
    }
  }
  return { busy, run, status: busy ? 'Working…' : status, note };
}
export function Stations({ s }: { s: ReturnType<typeof useRadio> }) {
  const [expanded, expand] = useState(false);
  const [naming, setNaming] = useState(false);
  const [view, select] = useState(''),
    [entries, list] = useState<Saved[]>([]),
    [name, rename] = useState(''),
    [code, paste] = useState(''),
    [query, search] = useState(''),
    [updates, show] = useState<Change[]>([]);
  const { busy, run, status, note } = useRequest();
  const load = async () => {
    list((await post<{ entries: Saved[] }>({ action: 'list' })).entries);
  };
  function toggle(tab: string) {
    if (busy) return;
    note('');
    if (view === tab) {
      select('');
      return;
    }
    select(tab);
    if (tab === 'Since yesterday')
      void run(async () => {
        show([]);
        const { changes } = await post<{ changes: Change[] }>({ action: 'changes' });
        const matches = changes.filter((c) => s.base.some((item) => item.id === c.id));
        show(matches);
        return matches.length ? 'Compared with yesterday’s UTC edition.' : 'No new coverage in this mix.';
      });
    else if (tab !== 'Calendar')
      void run(async () => {
        await load();
        return '';
      });
  }
  const kind = view === 'My stations' ? 'station' : view === 'Knowledge Vault' ? 'vault' : 'vote';
  const visible = entries.filter(
    (e) =>
      e.kind === kind &&
      (e.kind !== 'vault' || [e.note, e.title, e.publisher].join(' ').toLowerCase().includes(query.toLowerCase())),
  );
  function remove(e: Saved) {
    approve('Remove this entry from ' + view + '?', () =>
      run(async () => {
        await post({ action: 'delete', kind: e.kind, key: e.key });
        if (e.kind === 'vote') s.vote(s.votes.filter((v) => v.key !== e.key));
        await load();
        return 'Removed.';
      }),
    );
  }
  const studio = s.studio;
  const routine = studio.saved;
  const options = { format: s.format, count: s.count };
  const saving = busy || studio.busy;
  const disabled = saving || (studio.opened && !studio.valid);
  function saveStation() {
    const key = name.trim();
    if (!key || disabled) return;
    void studio.submit('save', async (profile) => {
      const { entries } = await post<{ entries: Saved[] }>({ action: 'list' });
      if (entries.some(e => e.kind === 'station' && e.key === key) && !confirm('Replace this station?')) return '';
      await post({ action: 'saveStation', name: key, profile });
      list([{ kind: 'station', key, profile }, ...entries.filter(e => e.kind !== 'station' || e.key !== key)]);
      rename('');
      setNaming(false);
      return key;
    }, options);
  }
  return (
    <>
      <Row>
        {(['Everyday', 'Driving', 'Workout'] as const).map((mode) => (
          <Action title={mode} disabled={saving} active={mode === s.mode} press={() => s.setMode(mode)} key={mode} />
        ))}
      </Row>
      {s.mode !== 'Everyday' && (
        <Label>
          {s.mode === 'Driving'
            ? 'Set up before driving. Use hands-free media controls where available.'
            : 'Continuous playback with large skip controls and a compact lineup.'}
        </Label>
      )}
      <Row>
        <button className="nd-primary" disabled={disabled} onClick={() => studio.submit('save', undefined, options)}>
          {studio.busy ? 'Working…' : studio.daily && !(studio.opened && studio.draft.minutes) ? 'Save Daily Mix' : 'Save playlist preferences'}
        </button>
        <button disabled={saving} aria-expanded={naming} onClick={() => setNaming(!naming)}>
          {naming ? 'Cancel' : 'Save as station'}
        </button>
        <Action title="My stations" disabled={saving} active={view === 'My stations'} press={() => toggle('My stations')} />
      </Row>
      {naming && <Panel>
        <label>Station name
          <input style={{ minWidth: 0, padding: 10, borderRadius: 10, border: '1px solid #c9bfef', fontSize: 16 }} disabled={saving} maxLength={80} value={name} onChange={e => rename(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); saveStation(); } }} />
        </label>
        <button className="nd-primary" disabled={disabled || !name.trim()} onClick={saveStation}>Save station</button>
      </Panel>}
      {studio.error && <p role="alert">{studio.error}</p>}
      {studio.notice && <p role="status">{studio.notice}</p>}
      <Action
        title={expanded ? 'Close station tools' : 'Station tools · Vault, calendar & more'}
        active={expanded}
        press={() => {
          expand(!expanded);
          select('');
          note('');
        }}
      />
      {expanded && (
        <Row>
          {['Since yesterday', 'Calendar', 'Knowledge Vault', 'Feedback'].map((tab) => (
            <Action title={tab} key={tab} active={view === tab} press={() => toggle(tab)} />
          ))}
        </Row>
      )}
      {routine && routine.routine !== 'On demand' && (
        <Action
          title={'Add recurring reminder · ' + routine.routine + ' ' + routine.time}
          disabled={busy}
          press={() =>
            approve(
              'Create a recurring pop-up reminder in NexDo using your account time zone? This may sync to connected calendars. Manage it separately in Tasks.',
              () =>
                run(async () => {
                  const { task } = await post<{ task: object }>({
                    action: 'schedule',
                    routine: routine.routine,
                    time: routine.time,
                  });
                  await post(task, '/api/tasks');
                  return 'Recurring reminder added to Tasks.';
                }),
            )
          }
        />
      )}
      {!!view && (
        <Panel>
          {view === 'My stations' && (
            <>
              <Label>
                Sharing includes topics, focus, preferred sources, duration, story limit and language. Check your
                focus for private information.
              </Label>
              <Entry title="Station code" value={code} set={paste} limit={2400} />
              <Action
                title="Review imported station"
                disabled={!code.trim()}
                press={() => {
                  try {
                    const p = readCode(code, s.current);
                    s.studio.edit();
                    s.studio.update(p);
                    s.studio.show(true);
                    select('');
                  } catch {
                    note('Invalid station code.');
                  }
                }}
              />
            </>
          )}
          {view === 'Calendar' && (
            <>
              <Label>
                Match the next 24 hours of calendar titles to available headlines on NexDo. Event details stay out
                of AI requests. Applies only to this mix.
              </Label>
              <Action
                title={s.calendar.length ? 'Remove calendar priority' : 'Find matching stories'}
                disabled={busy}
                press={() =>
                  run(async () => {
                    if (s.calendar.length) {
                      s.prioritize([]);
                      return 'Calendar priority removed.';
                    }
                    const { ids } = await post<{ ids: string[] }>({ action: 'calendar' });
                    const available = ids.filter((id) => s.base.some((i) => i.id === id));
                    s.prioritize(available);
                    return available.length
                      ? available.length + ' matching stories moved up.'
                      : 'No matching stories in your current interests.';
                  })
                }
              />
              {s.base
                .filter((i) => s.calendar.includes(i.id))
                .map((i) => (
                  <Label key={i.id}>{i.title}</Label>
                ))}
            </>
          )}
          {view === 'Since yesterday' &&
            updates.slice(0, 12).map((c) => {
              const item = s.base.find((i) => i.id === c.id);
              return item ? (
                <Panel key={c.id}>
                  <Label>
                    {c.label} · {item.title}
                  </Label>
                  {c.previous && <Label>Previously · {c.previous}</Label>}
                  <Link title={item.publisher} url={item.url} />
                </Panel>
              ) : null;
            })}
          {view === 'Knowledge Vault' && (
            <Entry title="Search notes, stories and publishers" value={query} set={search} />
          )}
          {view === 'Feedback' && (
            <Label>
              More or less changes the priority of similar publishers and topics. Remove feedback to undo it.
            </Label>
          )}
          {['My stations', 'Knowledge Vault', 'Feedback'].includes(view) && (
            <>
              {!visible.length && !busy && <Label>No matching entries yet.</Label>}
              {visible.map((e) => (
                <Panel key={e.key}>
                  {e.kind === 'station' ? (
                    <>
                      <Label>
                        {e.key} · {e.profile.focus || e.profile.topics.join(', ')}
                      </Label>
                      <Row>
                        <Action
                          title="Use station"
                          press={() => {
                            s.studio.apply(e.profile);
                            select('');
                          }}
                        />
                        <Action
                          title="Share code"
                          press={() =>
                            approve(
                              'Share this station? Focus: ' +
                                (e.profile.focus || 'none') +
                                '. Preferred sources: ' +
                                (e.profile.sources || 'none'),
                              () =>
                                run(async () => {
                                  const text = shareCode(e.profile);
                                  paste(text);
                                  return share(text);
                                }),
                            )
                          }
                        />
                      </Row>
                    </>
                  ) : e.kind === 'vault' ? (
                    <>
                      <Label>{e.title}</Label>
                      <Label>{e.note}</Label>
                      <Link title={e.publisher} url={e.url} />
                    </>
                  ) : (
                    <Label>
                      {e.direction} · {e.title}
                    </Label>
                  )}
                  <Action title="Remove" press={() => remove(e)} />
                </Panel>
              ))}
            </>
          )}
        </Panel>
      )}
      {!!status && <Label>{status}</Label>}
    </>
  );
}

export function StoryActions({ r }: { r: Reader }) {
  const item = r.active!.item;
  const [question, ask] = useState(''),
    [note, write] = useState(''),
    [language, set] = useState(
      ['English', 'Tamil', 'Hindi', 'Spanish'].includes(item.language) ? item.language : 'English',
    ),
    [result, show] = useState<Insight>();
  const { run, status, busy } = useRequest();
  function vote(direction: 'more' | 'less') {
    void run(async () => {
      await post({ action: 'vote', id: item.id, direction });
      r.station?.feedback?.({ key: item.id, direction, publisher: item.publisher, category: item.category });
      return 'Preference saved for your next mix.';
    });
  }
  function insight(task: string) {
    void run(async () => {
      const response = await post<Insight>({
        action: 'insight',
        task,
        question: task === 'ask' ? question : undefined,
        id: item.id,
        language,
        lens: task === 'why' ? r.station?.lens : undefined,
      });
      show(response);
      return '';
    });
  }
  if (r.answer)
    return (
      <Action
        title="Return to insights"
        press={() => {
          r.setAnswer(undefined);
          r.setExplore(true);
        }}
      />
    );
  return (
    <>
      <Action
        title={r.explore ? 'Resume story' : 'Ask, translate or save'}
        disabled={busy}
        press={() => r.setExplore(!r.explore)}
      />
      {r.explore && (
        <Panel>
          <Row>
            <Action title="More like this" press={() => vote('more')} />
            <Action title="Less like this" press={() => vote('less')} />
          </Row>
          <Label>
            AI actions send article text and your question to OpenAI. Personal insights include your profile focus,
            role, level and style. Check answers against the sources.
          </Label>
          <Row>
            {['English', 'Spanish', 'Tamil', 'Hindi'].map((v) => (
              <Action key={v} title={v} active={v === language} press={() => set(v)} />
            ))}
          </Row>
          <Row>
            <Action title="Translate brief" press={() => insight('translate')} />
            <Action title="Why it matters to me" press={() => insight('why')} />
            <Action title="Compare sources" press={() => insight('compare')} />
          </Row>
          <Entry title="Ask about this story" value={question} set={ask} />
          <Action title="Ask NexDo" disabled={!question.trim() || busy} press={() => insight('ask')} />
          {!!status && <Label>{status}</Label>}
          {result && (
            <>
              <Label>{result.text}</Label>
              <Row>
                {result.sources.map((v) => (
                  <Link key={v.url} title={v.publisher} url={v.url} />
                ))}
              </Row>
              <Row>
                {!r.station?.daily && (
                  <Action
                    title="Hear answer"
                    press={() => {
                      r.setAnswer(result);
                      r.setExplore(false);
                    }}
                  />
                )}
                <Action
                  title="Copy into note"
                  press={() =>
                    write(
                      [note, result.text, ...result.sources.map((v) => v.url)]
                        .filter(Boolean)
                        .join('\n')
                        .slice(0, 6000),
                    )
                  }
                />
              </Row>
            </>
          )}
          <Entry title="Personal note" value={note} set={write} limit={6000} />
          <Row>
            <Action
              title="Save to Knowledge Vault"
              press={() =>
                run(async () => {
                  await post({ action: 'vault', id: item.id, note });
                  return 'Saved in your Knowledge Vault.';
                })
              }
            />
            <Action
              title="Create task"
              press={() =>
                approve('Add “Review ' + item.title + '” with your note and the original link to Tasks?', () =>
                  run(async () => {
                    await post(
                      {
                        title: ('Review ' + item.title).slice(0, 160),
                        notes: (item.publisher + ' · ' + item.url + '\n' + note).slice(0, 4000),
                        idempotencyKey: 'listen:' + item.id,
                      },
                      '/api/tasks',
                    );
                    return 'Saved in Tasks.';
                  }),
                )
              }
            />
          </Row>
        </Panel>
      )}
    </>
  );
}
