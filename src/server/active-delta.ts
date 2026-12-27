import { createHash } from 'node:crypto';

// A complete ordered manifest makes deletes, completions and reopens unambiguous.
// Hash the joined record, since a subtask or category edit need not touch updatedAt.
export function activeDelta<T extends object>(owner: string, rows: T[], header: string) {
  const known = new Set(header.slice(0, 4096).split(','));
  const activeVersions: string[] = [];
  const tasks = [];
  for (const row of rows) {
    const syncVersion = createHash('sha256').update(JSON.stringify([owner, row])).digest('base64url').slice(0, 22);
    activeVersions.push(syncVersion);
    if (!known.has(syncVersion)) tasks.push({ ...row, syncVersion });
  }
  return { tasks, activeVersions };
}
