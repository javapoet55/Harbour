import { useState } from 'react';
import type { DiscoveryData } from './listen-discovery';
import { initial, type Profile } from './radio-plan';
export type Send = (body: object) => Promise<{ profile: Profile | null }>;
export type Studio = ReturnType<typeof useStudio>;
export function useStudio(data: DiscoveryData, send: Send) {
  const [saved, save] = useState(data.radioProfile),
    [once, temporary] = useState<Profile>();
  const profile = once ?? saved;
  const [draft, setDraft] = useState(profile ?? initial(data)),
    [prompt, write] = useState('');
  const [opened, open] = useState(false),
    [review, show] = useState(false),
    [busy, wait] = useState(false),
    [error, fail] = useState('');
  const [override, changeOverride] = useState<number>(),
    [custom, input] = useState('');
  const [daily, setDaily] = useState(true);
  function change(n?: number) {
    changeOverride(n);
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
    setDraft(profile ?? initial(data));
    write('');
    show(!!profile);
    open(true);
  }
  function apply(p?: Profile) {
    temporary(p);
    open(false);
    changeOverride(undefined);
    setDaily(!p?.minutes);
    input('');
    write('');
  }
  async function submit(action: 'preview' | 'save' | 'clear') {
    if (busy) return;
    wait(true);
    fail('');
    try {
      const result = await send(
        action === 'clear' ? { action } : { action, profile: draft, ...(action === 'preview' ? { prompt } : {}) },
      );
      if (action === 'preview') {
        if (!result.profile) throw Error('Try editing the fields directly.');
        setDraft(result.profile);
        show(true);
        write('');
      } else {
        save(result.profile ?? undefined);
        apply();
        setDaily(!result.profile?.minutes);
      }
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Try again.');
    } finally {
      wait(false);
    }
  }
  return {
    daily,
    setDaily,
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
