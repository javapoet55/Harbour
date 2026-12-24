import { customTopic, publicLabels } from './custom-discovery';
import { sourceRule } from './interest-sources';
import { isCustom, validInterest } from '@/lib/custom-interests';
import { topics } from '@/lib/listen-discovery';
import { blockedInput } from '@/lib/prompt-policy';
import { requestFor } from './discovery-request';

const fields = new Map([
  ['/v1/responses', 'input'],
  ['/v1/chat/completions', 'messages'],
  ['/v1/audio/speech', 'input'],
  ['/v1/images/generations', 'prompt'],
]);

function opaque(value: unknown, depth = 0): boolean {
  if (depth > 32) return true;
  if (typeof value === 'string') return /data:[^,\s]*;base64,/i.test(value);
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).some(([key, item]) =>
    /^(?:image_url|audio|file_data|file_id|file_url|previous_response_id|conversation|video_url)$/.test(key) ||
    (key === 'type' && /^(?:input_(?:audio|image|file|video)|image_url|item_reference|file)$/.test(String(item))) ||
    opaque(item, depth + 1));
}

// Reconstruct the complete scheduler template. A client-supplied flag, tool or
// category alone can never exempt a prompt from screening.
function scheduled(body: string, input: unknown) {
  if (typeof input !== 'string') return false;
  const stamp = /^As of (\d{4}-\d\d-\d\d \d\d:\d\d) UTC,/.exec(input)?.[1];
  if(!stamp)return false;
  if(topics.some(t => body === JSON.stringify(requestFor(t, stamp))))return true;
  // A private query is never exempt from screening. Validate the structured
  // fields and regenerate the entire request, including limits and domain filters.
  const marker = '\nInterest: ';
  if (input.includes(marker)) {
    const raw = JSON.parse(input.slice(input.lastIndexOf(marker) + marker.length));
    if (!raw || typeof raw.id !== 'string' || !isCustom(raw.id) || !validInterest(raw.id) ||
        blockedInput(raw) || opaque(raw)) return false;
    const filters = raw.urls?.length || raw.keywords?.length ? sourceRule.parse(raw) : undefined;
    return body === JSON.stringify(requestFor(customTopic('check', raw.id, filters), stamp));
  }
  return publicLabels.some(label=>input.includes(JSON.stringify(label)) && validInterest('custom:'+label) &&
    body===JSON.stringify(requestFor(customTopic('public','custom:'+label),stamp)));
}

export function allowedModelRequest(path: string, body: RequestInit['body']): boolean {
  const field = fields.get(path);
  if (!field || typeof body !== 'string') return false;
  try {
    const payload = JSON.parse(body);
    const input = payload[field];
    if (path === '/v1/responses' && payload.tools?.some((t: {type:string}) => t.type === 'web_search'))
      return scheduled(body, input);
    // Only local function tools are allowed outside scheduled discovery.
    if (payload.tools?.some((tool: {type:string}) => tool.type !== 'function')) return false;
    if ((field === 'prompt' || path === '/v1/audio/speech') && typeof input !== 'string') return false;
    if (!(typeof input === 'string' && input.trim()) && !(Array.isArray(input) && input.length)) return false;
    return !opaque(payload) && !blockedInput([payload.input, payload.instructions, payload.messages, payload.prompt]);
  } catch {
    return false;
  }
}

// Only server-built, text-only turns may open a Realtime socket.
export function allowedRealtimeText(input: string, instructions: string) {
  return typeof input === 'string' && !!input.trim() && input.length <= 8000 &&
    !opaque(input) && !blockedInput([input, instructions]);
}

// No server-side transcription or vision screening is available. Never mint a
// provider credential that would let a client bypass the server.
export const allowUnscreenedMedia = false;
export function mediaRefusal(message = 'NexDo can only check text right now. Type your request or use a public article link in Listen.') {
  return Response.json({
    code: 'AI_UNSCREENED_INPUT',
    error: message,
  }, { status: 403, headers: { 'Cache-Control': 'private, no-store' } });
}
