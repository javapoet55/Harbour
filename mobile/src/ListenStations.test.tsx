import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { ListenStations } from './ListenStations';
import { stations } from './listen-stations';
import type { Reader } from './use-reader';

const mockGet = jest.fn(),
  mockPost = jest.fn();
jest.mock('./api', () => ({ getApi: () => ({ get: mockGet, post: mockPost }) }));
jest.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: require('react-native').View }));
const broadcast = jest.fn();
const reader = { broadcast, rate: 1 } as unknown as Reader;
const item = { title: 'AI news', publisher: 'Publisher', id: 'a', kind: 'article' };
const groups = Object.fromEntries(stations.map((s) => [s.id, s.id === 'morning' ? [item] : []]));
beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(new Date(2026, 11, 17, 11, 59, 55));
  mockGet.mockResolvedValue({ owner: 'a', saved: [], groups });
  mockPost.mockResolvedValue({ ok: true });
});
afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});
it('switches the feature at local noon without replacing the playing brief', async () => {
  await render(<ListenStations owner="a" reader={reader} />);
  for (const station of stations) expect(screen.getAllByText(station.title)).toHaveLength(1);
  await fireEvent.press(screen.getByText('Morning AI Brief'));
  expect(broadcast).toHaveBeenCalledWith(
    expect.objectContaining({ owner: 'a', mode: 'Morning AI Brief', items: [item] }),
  );
  await act(async () => {
    jest.advanceTimersByTime(15000);
  });
  expect(screen.getByText('View · 3 min')).toBeTruthy();
  expect(broadcast).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByText('Breaking Tech'));
  expect(screen.getByText(/No matching stories/)).toBeTruthy();
  expect(broadcast).toHaveBeenCalledTimes(1);
});
it('saves the selected station and shows only bookmarks in the library', async () => {
  const view = await render(<ListenStations owner="a" reader={reader} />);
  await fireEvent.press(screen.getByLabelText('Save Developer Daily'));
  expect(mockPost).toHaveBeenCalledWith('/api/listen/stations?id=developer&saved=true', {});
  await view.rerender(<ListenStations owner="a" reader={reader} library />);
  expect(screen.getByText('Developer Daily')).toBeTruthy();
  expect(screen.queryByText('Morning AI Brief')).toBeNull();
  await fireEvent.press(screen.getByLabelText('Remove Developer Daily'));
  expect(screen.getByText(/Bookmark a station/)).toBeTruthy();
});
