import { randomUUID } from 'expo-crypto';
import { File, FileMode, Paths } from 'expo-file-system';

import { getApi } from '../api';

/**
 * Save an audio route's answer straight to `destination`, a piece at a time.
 *
 * WHY NOT `File.downloadFileAsync`: on Android it and `DownloadTask` use HTTP clients of their own,
 * without the cookies React Native keeps (expo-file-system 57, FileSystemDownload.kt and
 * FileSystemDownloadTask.kt), so every request would arrive signed out. `expo/fetch` shares those
 * cookies and streams its body, so the pieces go from it to a `FileHandle`.
 *
 * The file is written in the cache and moved into place once it is whole, so `destination` never
 * exists half-written. Whatever goes wrong, the partial file is deleted. Resolves to `false`, with
 * nothing saved, when the server has no such audio.
 */
export async function downloadAudio(path: string, destination: File, { accept = 'audio/mpeg', type = 'audio/', signal }: { accept?: string; type?: string; signal?: AbortSignal } = {}): Promise<boolean> {
  const partial = new File(Paths.cache, `download-${randomUUID()}.part`);
  try {
    partial.create();
    const handle = partial.open(FileMode.WriteOnly);
    let saved: boolean;
    try {
      saved = await getApi().requestStream(path, (bytes) => handle.writeBytes(bytes), { accept, type, signal });
    } finally {
      handle.close();
    }
    // `move` points the file it is called on at the new place, so the cleanup below must not see it.
    if (saved) await new File(partial.uri).move(destination, { overwrite: true });
    return saved;
  } finally {
    try {
      if (partial.exists) partial.delete();
    } catch {
      // The system clears the cache itself.
    }
  }
}
