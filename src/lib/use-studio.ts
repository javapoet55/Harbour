import { useState } from 'react';
import type { DiscoveryData } from './listen-discovery';
import { initial, type Profile } from './radio-plan';
export type Send = (body: object) => Promise<{ profile: Profile | null }>;
export type Studio = ReturnType<typeof useStudio>;
export function useStudio(data: DiscoveryData, send: Send, editingStation = false) {
  const [saved, save] = useState(data.radioProfile),
    [once, temporary] = useState<Profile>();
  const profile = once ?? saved;
  const [draft, setDraft] = useState(profile ?? initial(data)),
    [prompt, write] = useState('');
  const [opened, open] = useState(editingStation),
    [review, show] = useState(false),
    [busy, wait] = useState(false),
    [error, fail] = useState('');
  const [override, changeOverride] = useState<number>(),
    [custom, input] = useState('');
  const [daily, setDaily] = useState(saved?.daily ?? !saved?.minutes);
  const [mode, setMode] = useState<NonNullable<Profile['mode']>>(saved?.mode ?? 'Everyday');
  const [playback, tune] = useState<Pick<Profile, 'format' | 'count'>>({});
  const [notice, notify] = useState('');
  function change(n?: number) {
    changeOverride(n);
    tune({ count: playback.count });
    if (opened) update({ minutes: n ?? 0 });
    setDaily(false);
  }
  const minutes = daily ? 0 : (override ?? profile?.minutes ?? 0);
  const valid =
    draft.topics.length > 0 &&
    /^([01]\d|2[0-3]):[0-5]\d$/.test(draft.time) &&
    Number.isInteger(draft.minutes) &&
    draft.minutes >= 0 &&
    draft.minutes <= 60 &&
    Number.isInteger(draft.limit) &&
    draft.limit >= 0 &&
    draft.limit <= 30;
  function update(patch: Partial<Profile>) {
    setDraft({ ...draft, ...patch });
  }
  function edit() {
    fail('');
    notify('');
    setDraft({ ...(profile ?? initial(data)), minutes });
    write('');
    show(!!profile);
    open(true);
  }
  function apply(p?: Profile) {
    temporary(p);
    tune({});
    open(false);
    changeOverride(undefined);
    const active = p ?? saved;
    setDaily(active?.daily ?? !active?.minutes);
    setMode(active?.mode ?? 'Everyday');
    notify('');
    input('');
    write('');
  }
  async function submit(action: 'preview' | 'save' | 'clear', station?: (profile: Profile) => Promise<string>, options?: Pick<Profile, 'format' | 'count'>) {
    if (busy) return;
    wait(true);
    fail('');
    notify('');
    try {
      let next = opened ? draft : { ...(profile ?? initial(data)), minutes };
      // Resolve typed instructions before either save. Never persist the previous draft on failure.
      if (action !== 'clear' && opened && prompt.trim()) {
        const result = await send({ action: 'preview', profile: next, prompt: prompt.trim() });
        if (!result.profile) throw Error('Try editing the fields directly.');
        next = result.profile;
        setDraft(next);
        show(true);
        write('');
      }
      if (action === 'preview') return;
      const useDaily = daily && !next.minutes;
      const settings = { ...next, daily: useDaily, mode,
        format: useDaily || next.minutes !== minutes ? undefined : options?.format,
        count: useDaily ? undefined : options?.count,
      };
      if (station) {
        const name = await station(settings);
        if (!name) return;
        apply(settings);
        notify('Saved “' + name + '” in My stations.');
        return;
      }
      const result = await send(action === 'clear' ? { action } : { action, profile: settings });
      if (action === 'save' && !result.profile) throw Error('Could not save your mix.');
      save(result.profile ?? undefined);
      apply();
      setDaily(result.profile?.daily ?? !result.profile?.minutes);
      setMode(result.profile?.mode ?? 'Everyday');
      notify(result.profile ? 'Saved your listening preferences.' : 'Listening preferences cleared.');
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Try again.');
    } finally {
      wait(false);
    }
  }
  return {
    playback,
    tune,
    notice,
    mode,
    setMode,
    daily,
    setDaily: (value: boolean) => {
      setDaily(value);
      if (value && opened) update({ minutes: 0 });
    },
    saved,
    once,
    profile,
    draft,
    valid,
    prompt,
    write,
    opened,
    open,
    review,
    show,
    busy,
    error,
    minutes,
    override,
    custom,
    input,
    change,
    edit,
    apply,
    update,
    submit,
  };
}
