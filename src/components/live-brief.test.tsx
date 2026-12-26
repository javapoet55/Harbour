// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { LiveBrief } from './live-brief';

const sdk = vi.hoisted(() => ({ createNuanceConversation: vi.fn() }));
vi.mock('@nuancelabs/js-sdk', () => sdk);
it('waits for consent, opens once, shows captions and live cards, and stops media on close', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const show = vi.fn();
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { value: show, configurable: true });
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const facts = { heading: 'Today', timeZone: zone, cards: [{ title: 'Review', detail: '10 AM' }], warnings: [] };
  const get = vi.fn(async (_url: string, options: RequestInit) => {
    if (options.method !== 'POST')
      return Response.json({ enabled: true, owner: 'a', persona: 'mira', timeZone: zone });
    const body = JSON.parse(String(options.body));
    expect(body.consent).toBe(true);
    expect(body.owner).toBe('a');
    return Response.json(
      body.tool ? { ...facts, heading: 'Open tasks' } : { opening: 'Brief', facts, token: 'fake' },
    );
  });
  vi.stubGlobal('fetch', get);
  let emit: (event: { type: string }) => void = () => {};
  let transcript: (event: { type: string; delta: string }) => void = () => {};
  let tool: (event: object) => Promise<void> = async () => {};
  const send = vi.fn(async () => {}),
    stop = vi.fn(async () => {}),
    result = vi.fn();
  sdk.createNuanceConversation.mockImplementation((options) => ({
    onChange: (fn: typeof emit) => {
      emit = fn;
    },
    onInterfaceEvent: (fn: typeof transcript) => {
      transcript = fn;
    },
    onToolCall: (fn: typeof tool) => {
      tool = fn;
    },
    sendInterfaceEvent: send,
    sendToolResult: result,
    connect: async () => {
      expect(options.mediaDevices.cameraEnabled).toBe(false);
      await options.token();
      emit({ type: 'avatar-presented' });
      emit({ type: 'avatar-presented' });
    },
    disconnect: stop,
  }));
  const click = async (title: string) =>
    act(async () => {
      Array.from(host.querySelectorAll('button'))
        .find((b) => b.textContent?.includes(title))!
        .click();
    });
  try {
    await act(async () => root.render(<LiveBrief />));
    await click('Talk to Mira');
    expect(show).toHaveBeenCalled();
    expect(sdk.createNuanceConversation).not.toHaveBeenCalled();
    await click('Allow and start');
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(send).toHaveBeenCalledWith({ type: 'response.create', response: { instructions: 'Brief' } });
    expect(host.textContent).toContain('Review');
    await act(async () => transcript({ type: 'session.output_transcript.delta', delta: 'Good morning' }));
    expect(host.textContent).toContain('Good morning');
    await act(async () => tool({ name: 'read_schedule', callId: 'call', arguments: { kind: 'tasks' } }));
    expect(result).toHaveBeenCalledWith('call', expect.objectContaining({ heading: 'Open tasks' }));
    expect(host.textContent).toContain('Open tasks');
    await click('End');
    expect(stop).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
  }
});
