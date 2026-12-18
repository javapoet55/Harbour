import { afterEach, expect, it, vi } from 'vitest';
import { converse } from '../../mobile/src/voice/screened';
import { listenLocal } from './local-voice';

afterEach(() => vi.unstubAllGlobals());

function setup() {
  const controller = new AbortController();
  const io = {
    phase: vi.fn(),
    listen: vi.fn().mockResolvedValueOnce('  My next task? ').mockResolvedValue('Stop listening.'),
    ask: vi.fn().mockResolvedValue({ voiceEnabled: true, spoken: 'Prepare slides' }),
    speak: vi.fn().mockResolvedValue(undefined),
  };
  return { controller, io, run: () => converse(controller.signal, io) };
}

it('waits for playback before reopening the mic and keeps stop commands local', async () => {
  const { io, run } = setup();
  io.speak.mockImplementation(async () => expect(io.listen).toHaveBeenCalledTimes(1));
  await run();
  expect(io.phase.mock.calls.flat()).toEqual(['listening', 'processing', 'speaking', 'listening']);
  expect(io.ask.mock.calls).toEqual([['My next task?']]);
  expect(io.speak).toHaveBeenCalledWith('Prepare slides');
});

it('pauses for explicit confirmation', async () => {
  const { io, run } = setup();
  io.ask.mockResolvedValue({ voiceEnabled: true, spoken: 'Apply?', confirmation: { actionId: '123' } });
  await run();
  expect(io.listen).toHaveBeenCalledTimes(1);
  expect(io.speak).toHaveBeenCalledWith('Apply?');
});

it('stops on a restricted or muted response', async () => {
  const { io, run } = setup();
  io.ask.mockResolvedValue({ voiceEnabled: false, spoken: 'Blocked' });
  await run();
  expect(io.speak).not.toHaveBeenCalled();
  expect(io.listen).toHaveBeenCalledTimes(1);
});

it('drops transcripts after cancellation', async () => {
  const { controller, io, run } = setup();
  const pending = run();
  controller.abort();
  await pending;
  expect(io.ask).not.toHaveBeenCalled();
});

it('drops late answers after cancellation', async () => {
  const { controller, io, run } = setup();
  io.ask.mockImplementation(async () => {
    controller.abort();
    return { spoken: 'late', voiceEnabled: true };
  });
  await run();
  expect(io.speak).not.toHaveBeenCalled();
});

it('never starts a recognizer without local processing', async () => {
  const start = vi.fn();
  vi.stubGlobal('window', { SpeechRecognition: class { start = start; } });
  await expect(listenLocal(new AbortController().signal)).rejects.toThrow('On-device');
  expect(start).not.toHaveBeenCalled();
});

it('requires local processing and waits until capture ends', async () => {
  vi.stubGlobal('window', { SpeechRecognition: class {
    processLocally = false;
    onresult = vi.fn();
    onend = vi.fn();
    start() {
      expect(this.processLocally).toBe(true);
      this.onresult({ results: [[{ transcript: ' My plan ' }]] });
      this.onend();
    }
  } });
  await expect(listenLocal(new AbortController().signal)).resolves.toBe('My plan');
});
