import { useState } from 'react';
import { isCustom, labelOf } from '@/lib/custom-interests';
import type { InterestSources } from '@/lib/listen-discovery';
import { sourceList, suggestionRequest } from '../../../mobile/src/listen-custom-topics';

export function InterestEditor({
  initial,
  interests,
  busy,
  save,
}: {
  initial?: InterestSources[];
  interests: string[];
  busy: boolean;
  save: (rules: InterestSources[]) => void;
}) {
  const [fields, setFields] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      (initial ?? []).flatMap((r) => [
        [r.id + ':websites', r.urls.join('\n')],
        [r.id + ':keywords', r.keywords.join('\n')],
      ]),
    ),
  );
  const [choices, setChoices] = useState<Record<string, string[]>>({});
  const [finding, setFinding] = useState('');
  const [error, report] = useState('');
  const custom = interests.filter(isCustom);
  async function suggest(id: string, field: 'websites' | 'keywords') {
    const key = id + ':' + field;
    setFinding(key);
    report('');
    try {
      const response = await fetch('/api/listen/profile', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(suggestionRequest(id, field)),
      });
      const result = await response.json();
      if (!response.ok) throw Error(result.error || 'Try another topic.');
      setChoices((old) => ({ ...old, [key]: result.suggestions }));
    } catch (e) {
      report(e instanceof Error ? e.message : 'Suggestions unavailable.');
    } finally {
      setFinding('');
    }
  }
  return (
    <>
      {custom.map((id) => (
        <details key={id} className="web-section">
          <summary>
            {labelOf(id)} <span>Sources & keywords</span>
          </summary>
          <small>
            Up to 10 per field, one per line. AI suggestions share only the topic name with OpenAI.
          </small>
          {(['websites', 'keywords'] as const).map((field) => {
            const key = id + ':' + field;
            return (
              <div key={key}>
                <label>
                  {field === 'websites' ? 'Websites' : 'Keywords'}
                  <textarea
                    className="harbor-input"
                    rows={3}
                    value={fields[key] ?? ''}
                    disabled={busy}
                    onChange={(e) => setFields({ ...fields, [key]: e.target.value })}
                  />
                </label>
                <div className="nd-options">
                  <button type="button" disabled={busy || !!finding} onClick={() => suggest(id, field)}>
                    {finding === key ? 'Searching…' : 'AI suggest ' + field}
                  </button>
                  {choices[key]?.map((value) => (
                    <button
                      type="button"
                      key={value}
                      disabled={busy}
                      onClick={() => {
                        try {
                          setFields({
                            ...fields,
                            [key]: sourceList((fields[key] ?? '') + '\n' + value).join('\n'),
                          });
                          report('');
                        } catch {
                          report('Use up to 10 entries per field.');
                        }
                      }}
                    >
                      + {value}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </details>
      ))}
      {error && <p role="alert">{error}</p>}
      <button
        className="nd-primary"
        disabled={busy || !interests.length || !!finding}
        onClick={() => {
          try {
            report('');
            save(
              custom
                .map((id) => ({
                  id,
                  urls: sourceList(fields[id + ':websites'] ?? ''),
                  keywords: sourceList(fields[id + ':keywords'] ?? ''),
                }))
                .filter((r) => r.urls.length || r.keywords.length),
            );
          } catch {
            report('Use up to ten websites or keywords per topic.');
          }
        }}
      >
        Save interests
      </button>
    </>
  );
}
