import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { BriefLengths, StoryActions } from './radio-actions';
import type { Reader } from './use-reader';

const mockPost = jest.fn();
jest.mock('./api', () => ({ getApi: () => ({ post: mockPost }) }));
const item = {
  title: 'AI in retail',
  id: 'a'.repeat(64),
  url: 'https://example.org/report',
  publisher: 'Daily',
  language: 'English',
};
const start = jest.fn();
const r = {
  active: { item, mode: 'brief' },
  start,
  source: { task: 'Compare retail costs', why: 'Costs are changing.', personal: true },
} as unknown as Reader;
beforeEach(() => {
  jest.clearAllMocks();
});
it('offers all three durations before charging for generation', async () => {
  await render(<BriefLengths r={r} />);
  await fireEvent.press(screen.getByText('Ash'));
  await fireEvent.changeText(screen.getByLabelText('What matters to you? (optional)'), 'Retail');
  expect(start).not.toHaveBeenCalled();
  for (const [label, seconds] of [
    ['30 sec', 30],
    ['1 min', 60],
    ['3 min', 180],
  ] as const) {
    await fireEvent.press(screen.getByText(label));
    expect(start).toHaveBeenLastCalledWith(item, 'brief', seconds, 'Retail', 'ash');
  }
});
it('adds the displayed insight to tasks once and asks a contextual follow-up', async () => {
  mockPost
    .mockResolvedValueOnce({})
    .mockResolvedValueOnce({ text: 'Retail costs rose.' })
    .mockResolvedValueOnce({ text: 'The article says so.' });
  await render(<StoryActions r={r} />);
  expect(screen.getByText('Why this matters to you')).toBeTruthy();
  await fireEvent.press(screen.getByText('+ Add to Tasks'));
  await screen.findByText('Added to Tasks ✓');
  expect(mockPost.mock.calls[0][0]).toBe('/api/tasks');
  expect(mockPost.mock.calls[0][1]).toMatchObject({
    title: 'Compare retail costs',
    notes: expect.stringContaining(item.url),
    idempotencyKey: expect.stringContaining(item.id),
  });
  await fireEvent.press(screen.getByText('Added to Tasks ✓'));
  expect(mockPost).toHaveBeenCalledTimes(1);
  await fireEvent.changeText(screen.getByLabelText('Ask about this article'), 'What changed?');
  await fireEvent.press(screen.getByText('Ask NexDo'));
  await screen.findByText('Retail costs rose.');
  await fireEvent.changeText(screen.getByLabelText('Ask a follow-up'), 'How do you know?');
  await fireEvent.press(screen.getByText('Ask NexDo'));
  await waitFor(() =>
    expect(mockPost.mock.calls[2][1].previous).toEqual({
      question: 'What changed?',
      answer: 'Retail costs rose.',
    }),
  );
});
