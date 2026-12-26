'use client';
import { Fragment, useEffect, useState, type ReactNode } from 'react';

// Page-level queries may have started before /api/me. Remount after a correction,
// but never discard an open editor or unsaved form.
export function ZoneRefresh({children}:{children:ReactNode}) {
  const [revision, refresh] = useState(0);
  const [pending, prompt] = useState(false);
  useEffect(() => {
    let dirty = false;
    const edited = () => { dirty = true; };
    const changed = () => {
      if (dirty || document.querySelector('dialog[open], [role="dialog"]')) prompt(true);
      else refresh(v => v + 1);
    };
    document.addEventListener('input', edited);
    window.addEventListener('harbor:zone-changed', changed);
    return () => {
      document.removeEventListener('input', edited);
      window.removeEventListener('harbor:zone-changed', changed);
    };
  }, [revision]);
  return <>
    {pending && <p role="status">Time zone updated. Save your edits, then <button onClick={() => {prompt(false);refresh(v=>v+1);}}>refresh dates</button>.</p>}
    <Fragment key={revision}>{children}</Fragment>
  </>;
}
