/** Android uses the same curated, server-ranked and account-scoped feeds as iOS. */
export type ListenVideo = {
  id: string; title: string; channel: string; publishedAt: string; views: number; likes: number;
};
export type VideoResult = {
  status: 'ready' | 'disabled' | 'unavailable';
  videos: ListenVideo[];
  selection?: { eligible: number; channels: number; latest: number; complete: boolean; keywords?: number; websites?: number };
};
export type VideoBookmarks = { owner: string; videos: ListenVideo[] };
export type VideoCategory = { id: string; label: string };
export function videoCategories(interests: string[], builtIn: readonly VideoCategory[]): VideoCategory[] {
  const visible = [...new Set(interests)].flatMap(id => {
    const topic = builtIn.find(t => t.id === id);
    return topic ? [{ id, label: topic.label }] : id.startsWith('custom:') && id.length > 7
      ? [{ id, label: id.slice(7) }] : [];
  });
  const pinned = [{ id: 'money', label: 'Money & Finance' }, { id: 'entertainment', label: 'Entertainment' }, { id: 'news', label: 'News' }];
  pinned.forEach((topic, index) => visible.splice(Math.min(index + 2, visible.length), 0, topic));
  return visible;
}
export const videoRequest = (category: string) => ({ action: 'videos' as const, category });
export function bookmarkRequest(owner: string, operation: 'list'): { action: 'videoBookmarks'; owner: string; operation: 'list' };
export function bookmarkRequest(owner: string, operation: 'save' | 'remove', video: ListenVideo): object;
export function bookmarkRequest(owner: string, operation: 'list' | 'save' | 'remove', video?: ListenVideo) {
  const base = { action: 'videoBookmarks', owner, operation };
  if (operation === 'list') return base;
  if (!video) throw Error('Choose a video.');
  if (operation === 'remove') return { ...base, videoId: video.id };
  // The API is strict; only send the documented bookmark fields.
  const { id, title, channel, publishedAt, views, likes } = video;
  return { ...base, video: { id, title, channel, publishedAt, views, likes } };
}
export function accountVideos(owner: string, result: VideoBookmarks) {
  if (result.owner !== owner) throw Error('Account changed. Refresh and try again.');
  return result.videos;
}
export function videoUrl(id: string) {
  if (!/^[A-Za-z0-9_-]{11}$/.test(id)) throw Error('Invalid video link.');
  return 'https://www.youtube.com/watch?v=' + id;
}
export function videoStatus(result: VideoResult) {
  if (result.status === 'disabled') return 'Video picks are not configured yet.';
  if (result.status === 'unavailable') return 'Video picks are temporarily unavailable. Try again.';
  if (result.videos.length < 10) return 'Showing available eligible English videos. Fewer than ten may be available.';
  if (result.selection?.complete === false) return 'Showing available videos. The search may be incomplete; refresh later.';
  return '';
}
