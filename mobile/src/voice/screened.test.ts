import { converse, endsConversation } from './screened';

it('reprompts once and sends no empty input to the planner', async () => {
  const io = { phase: jest.fn(), listen: jest.fn(async () => ''), ask: jest.fn(), speak: jest.fn() };
  await expect(converse(new AbortController().signal, io)).rejects.toThrow('typing');
  expect(io.listen).toHaveBeenCalledTimes(2);
  expect(io.speak).toHaveBeenCalledTimes(1);
  expect(io.ask).not.toHaveBeenCalled();
});

it('protects corrections and stops before proposal approval', async () => {
  expect(endsConversation('I’m done for now.')).toBe(true);
  expect(endsConversation('Cancel my appointment')).toBe(false);
  const io = { phase: jest.fn(), listen: jest.fn(async () => 'No, actually Tuesday'),
    ask: jest.fn(async () => ({ spoken: 'Review Tuesday', confirmation: {}, voiceEnabled: true })), speak: jest.fn() };
  await converse(new AbortController().signal, io);
  expect(io.ask).toHaveBeenCalledTimes(1);
  expect(io.ask).toHaveBeenCalledWith('No, actually Tuesday');
});

it.each(['Yes.', 'Apply the plan', 'No'])('keeps %s out of the proposal mutation path', async words => {
  const io = { phase: jest.fn(), listen: jest.fn(async () => words), ask: jest.fn(), speak: jest.fn() };
  await expect(converse(new AbortController().signal, io)).rejects.toThrow('on screen');
  expect(io.ask).not.toHaveBeenCalled();
});
