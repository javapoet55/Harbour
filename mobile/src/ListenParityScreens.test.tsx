import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { ListenVideoPicks } from './ListenVideoPicks';
import { ListenInterestEditor } from './ListenInterestEditor';
import type { ListenVideo } from './listen-video-picks';

jest.mock('react-native-webview', () => ({ WebView: 'WebView' }));
jest.mock('./config', () => ({ getApiUrl: () => 'https://example.test' }));
const mockPost = jest.fn();
jest.mock('./api', () => ({ getApi: () => ({ post: mockPost }) }));
const video: ListenVideo = { id: 'abcdefg1234', title: 'Fresh video', channel: 'Creator', publishedAt: '2026-12-23T00:00:00Z', views: 200, likes: 5 };

beforeEach(() => { mockPost.mockReset(); });

it('renders the curated feed, bookmarks a video and requests a custom category', async () => {
  mockPost.mockImplementation((_path, body) => Promise.resolve(body.action === 'videos'
    ? { status: 'ready', videos: [video], selection: { complete: true } }
    : { owner: 'alice', videos: body.operation === 'save' ? [video] : [] }));
  await render(<ListenVideoPicks owner="alice" interests={['ai', 'custom:Pro basketball']} />);
  await screen.findByText('Fresh video');
  await waitFor(() => expect(screen.queryByText('Syncing saved videos…')).toBeNull());
  expect(mockPost).toHaveBeenCalledWith('/api/listen/discovery', { action: 'videos', category: 'ai' }, { timeoutMs: 125000 });
  await fireEvent.press(screen.getByText('Bookmark'));
  await screen.findByText('Remove bookmark');
  expect(mockPost).toHaveBeenCalledWith('/api/listen/discovery', { action: 'videoBookmarks', operation: 'save', owner: 'alice', video });
  await fireEvent.press(screen.getByText('Pro basketball'));
  await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/api/listen/discovery', { action: 'videos', category: 'custom:Pro basketball' }, { timeoutMs: 125000 }));
});

it('does not expose another account’s saved videos', async () => {
  mockPost.mockResolvedValue({ owner: 'other-account', videos: [video] });
  await render(<ListenVideoPicks owner="alice" interests={['ai']} savedOnly />);
  await screen.findByText(/Account changed/);
  expect(screen.queryByText('Fresh video')).toBeNull();
});

it('adds a custom interest, requests suggestions, and saves only selected sources', async () => {
  mockPost.mockImplementation((_path, body) => Promise.resolve({ suggestions: body.field === 'websites' ? ['espn.com'] : ['NBA'] }));
  const apply = jest.fn();
  await render(<ListenInterestEditor data={{ interests: ['ai'], language: 'Any language', feeds: [], saved: [] }} busy={false} color="#29304a" apply={apply} />);
  await fireEvent.changeText(screen.getByLabelText('Custom interest name'), 'Pro basketball');
  await fireEvent.press(screen.getByText('Add custom interest'));
  await fireEvent.press(screen.getByText('AI suggest websites'));
  await fireEvent.press(await screen.findByText('+ espn.com'));
  await fireEvent.press(screen.getByText('AI suggest keywords'));
  await fireEvent.press(await screen.findByText('+ NBA'));
  await fireEvent.press(screen.getByText('Save interests'));
  expect(mockPost).toHaveBeenCalledWith('/api/listen/profile', { action: 'suggest', name: 'Pro basketball', field: 'websites' }, { timeoutMs: 60000 });
  expect(apply).toHaveBeenCalledWith(['ai','custom:Pro basketball'], 'Any language', [{id:'custom:Pro basketball',urls:['espn.com'],keywords:['NBA']}]);
});

it('shows free Bloomberg playback only in Stock Market, independently of all ten picks', async () => {
  const picks = Array.from({length: 10}, (_, i) => ({ ...video, id: 'abcdefghij' + i, title: 'Stock pick ' + i }));
  mockPost.mockImplementation((_path, body) => Promise.resolve(body.action === 'videos'
    ? { status: 'ready', videos: picks } : { owner: 'alice', videos: [] }));
  const fetchPlayer = jest.spyOn(global, 'fetch').mockResolvedValue({
    url: 'https://example.test/api/listen/bloomberg', ok: true,
    headers: { get: () => 'text/html' }, text: async () => '<html>Player</html>',
  } as unknown as Response);
  try {
    await render(<ListenVideoPicks owner="alice" interests={['ai', 'markets']} />);
    await screen.findByText('Stock pick 9');
    expect(screen.queryByText('Bloomberg Live')).toBeNull();
    await fireEvent.press(screen.getByText('Stock Market'));
    await screen.findByText('Bloomberg Live');
    await screen.findByText('Stock pick 9');
    expect(fetchPlayer).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByText('Watch'));
    await waitFor(() => expect(fetchPlayer).toHaveBeenCalledTimes(1));
    expect(screen.getAllByText(/^Stock pick /)).toHaveLength(10);
    await fireEvent.press(screen.getByText('Close'));
    expect(screen.getAllByText(/^Stock pick /)).toHaveLength(10);
    await fireEvent.press(screen.getByText('Money & Finance'));
    expect(screen.queryByText('Bloomberg Live')).toBeNull();
  } finally {
    fetchPlayer.mockRestore();
  }
});
