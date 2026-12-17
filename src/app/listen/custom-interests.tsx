import { useState } from 'react';
import { Plus, X } from 'lucide-react';
import {
  customLimit,
  interestError,
  isCustom,
  labelOf,
  normalizeLabel,
  prefix,
} from '@/lib/custom-interests';
import './custom-interests.css';

export function CustomInterests({
  interests,
  toggle,
  busy,
}: {
  interests: string[];
  toggle: (id: string) => void;
  busy: boolean;
}) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const custom = interests.filter(isCustom);
  return (
    <div className="custom-interests">
      <label htmlFor="new-interest">
        Your own interests{' '}
        <small>
          {custom.length} / {customLimit}
        </small>
      </label>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const problem = interestError(draft, interests);
          setError(problem);
          if (!problem) {
            toggle(prefix + normalizeLabel(draft));
            setDraft('');
          }
        }}
      >
        <input
          id="new-interest"
          maxLength={60}
          value={draft}
          placeholder="Try robotics or electric cars"
          autoComplete="off"
          aria-describedby="interest-hint"
          onChange={(e) => {
            setDraft(e.target.value);
            setError('');
          }}
        />
        <button type="submit" className="nd-primary" disabled={busy || !draft.trim()}>
          <Plus size={18} /> Add
        </button>
      </form>
      {error && <span role="alert">{error}</span>}
      {!!custom.length && (
        <div className="nd-options">
          {custom.map((id) => (
            <button
              key={id}
              type="button"
              aria-label={'Remove ' + labelOf(id)}
              disabled={busy}
              onClick={() => {
                toggle(id);
                setError('');
              }}
            >
              {labelOf(id)} <X size={16} />
            </button>
          ))}
        </div>
      )}
      <small id="interest-hint">
        Save to follow these topics. NexDo searches OpenAI and Google News every six hours. Leave out personal
        details.
      </small>
    </div>
  );
}
