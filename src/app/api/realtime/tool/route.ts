import { foodQuerySchema } from '@/server/voice/food';
import { productData } from '@/server/shopping/food/service';
import { healthRoute } from '@/server/health/telemetry';
import { calendarVoiceToolNames } from '@/server/voice/configuration';
import { requireUser } from '@/server/auth';
import { executeVoiceTool, validateVoiceTool, verifyVoiceCreation } from '@/server/voice/tools';
import { z } from 'zod';
const envelope = z.object({ verifyOnly: z.literal(true).optional(), consent: z.literal(true), scope: z.enum(['general', 'calendar', 'food']).optional(), sessionId: z.string().uuid(), callId: z.string().min(1).max(200), name: z.string().max(50), projectId: z.string().min(1).max(100).optional(), arguments: z.record(z.string(), z.unknown()) }).strict();
const headers = { 'Cache-Control': 'private, no-store' };
async function healthHandlerPOST(req: Request) {
  try {
    const user = await requireUser();
    const expectedOwner = req.headers?.get('x-nexdo-owner');
    if (expectedOwner && expectedOwner !== user.id) return Response.json({ error: 'Account changed. Refresh and try again.' }, { status: 409 });
    const raw = await req.text();
    if (raw.length > 16384) return Response.json({ success: false, error: 'Request too large.' }, { status: 413, headers });
    let body;
    try { body = envelope.parse(JSON.parse(raw)); if (body.scope !== 'food') validateVoiceTool(body.name, body.arguments); }
    catch { return Response.json({ success: false, error: 'Invalid tool arguments. Ask the user to clarify.' }, { status: 400, headers }); }
    if (body.projectId && (body.scope === 'food' || body.scope === 'calendar' || !['create_task', 'create_reminder'].includes(body.name))) {
      return Response.json({ success: false, error: 'A folder can only be assigned when creating a task or reminder.' }, { status: 400, headers });
    }
    if (body.verifyOnly && (body.scope === 'food' || !['create_task', 'create_calendar_event'].includes(body.name))) {
      return Response.json({ success: false, error: 'Unsupported verification.' }, { status: 400, headers });
    }
    if (body.scope === 'food') {
      if (body.name !== 'lookup_food') return Response.json({ success: false, error: 'Food voice supports food lookups only.' }, { status: 400, headers });
      const query = foodQuerySchema.safeParse(body.arguments);
      if (!query.success) return Response.json({ success: false, error: 'Specify a food name and any known brand or barcode.' }, { status: 400, headers });
      try {
        const facts = await productData.lookup(query.data);
        return Response.json({ success: true, facts, ...(facts ? {} : { error: 'No verified food match. Product nutrition and allergens are unknown.' }) }, { headers });
      } catch { return Response.json({ success: false, error: 'Food data is temporarily unavailable. Do not invent product facts.' }, { headers }); }
    }
    if (body.scope === 'calendar' && !calendarVoiceToolNames.includes(body.name)) return Response.json({ success: false, error: 'Calendar voice only supports appointments and events.' }, { status: 400, headers });
    if (body.verifyOnly) {
      const check = await verifyVoiceCreation(user.id, body.sessionId, body.callId, body.name, body.arguments, body.projectId);
      return Response.json(check, { status: check.success ? 200 : 409, headers });
    }
    const result = await executeVoiceTool(user.id, body.sessionId, body.callId, body.name, body.arguments, body.projectId);
    return Response.json(result, { headers });
  } catch (error) {
    if (error instanceof Error && error.message === 'UNAUTHENTICATED') return Response.json({ success: false, error: 'Sign in required.' }, { status: 401, headers });
    return Response.json({ success: false, uncertain: true, error: 'Could not confirm the operation. It may have partially succeeded. Check current tasks before retrying; never claim success.' }, { status: 500, headers });
  }
}

export const POST = healthRoute('POST /api/realtime/tool', healthHandlerPOST);
