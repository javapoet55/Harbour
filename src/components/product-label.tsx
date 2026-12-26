'use client';
import { useContext, useRef, useState } from 'react';
import { WebOwner } from './app-shell';
import { voicePost } from '@/lib/web-voice';
import type { GroceryItem } from '@/lib/shopping';

type Detector = new () => { detect: (photo: ImageBitmap) => Promise<Array<{ rawValue: string }>> };
export function ProductLabel({ apply }: { apply: (fields: Partial<GroceryItem>) => void }) {
  const owner = useContext(WebOwner);
  const [label, update] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, tell] = useState('');
  const input = useRef<HTMLInputElement>(null);
  async function scan(file: File) {
    setBusy(true);
    update('');
    try {
      if (file.size > 12000000 || !/^image\/(jpeg|png|webp)$/.test(file.type))
        throw Error('Choose a JPEG, PNG or WebP up to 12 MB.');
      const bitmap = await createImageBitmap(file);
      try {
        const Detector = (window as Window & { TextDetector?: Detector }).TextDetector;
        if (!Detector) throw Error('This browser cannot scan labels locally. Paste the printed text below.');
        const rows = await new Detector().detect(bitmap);
        update(
          rows
            .slice(0, 16)
            .map((row) => row.rawValue.slice(0, 160))
            .join('\n'),
        );
        tell(
          rows.length ? 'Review the text before using autofill.' : 'No text detected. Enter the label below.',
        );
      } finally {
        bitmap.close();
      }
    } catch (e) {
      tell(e instanceof Error ? e.message : 'Unable to read the label.');
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }
  async function identify() {
    const text = label
      .split(/[\r\n]+/)
      .map((v) => v.trim())
      .filter(Boolean);
    if (text.length > 16 || text.some((v) => v.length > 160)) {
      tell('Use up to 16 lines of 160 characters each.');
      return;
    }
    setBusy(true);
    try {
      const result = await voicePost(
        '/api/shopping/recognize',
        owner,
        { consent: true, labels: [], text },
        AbortSignal.timeout(60000),
      );
      apply(result);
      tell('Review the suggested fields before saving.');
    } catch (e) {
      tell(e instanceof Error ? e.message : 'Enter item details manually.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="web-photo">
      <label>
        Product photo
        <input
          type="file"
          ref={input}
          disabled={busy}
          accept="image/jpeg,image/png,image/webp"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void scan(file);
          }}
        />
      </label>
      <textarea
        disabled={busy}
        aria-label="Printed label text"
        placeholder="Paste or review printed product text"
        value={label}
        onChange={(e) => update(e.target.value)}
      />
      <small>
        Only this text goes to OpenAI for autofill. Remove any personal details. The photo stays on your
        device.
      </small>
      <button type="button" disabled={!owner || busy || !label.trim()} onClick={identify}>
        {busy ? 'Working…' : 'Autofill with AI'}
      </button>
      <p role="status">{notice}</p>
    </div>
  );
}
