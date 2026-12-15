import { z } from 'zod';
import { requireUser } from '@/server/auth';
import { pushEventToExternal } from '@/server/calendar-sync';
import { calendarPushMessage } from '@/lib/calendar-push';
import { jsonError } from '@/lib/http';
import { ExecuteError } from '@/server/execute-email/provider';
import { approval, scheduleInput, selection, simulationEnabled } from '@/server/shopping-agent/domain';
import { applyPickup, preview, schedule, send, snapshot } from '@/server/shopping-agent/service';

const command = z.discriminatedUnion('operation', [
  z.object({
    operation: z.literal('schedule'),
    input: scheduleInput,
    allowScheduleConflict: z.boolean().optional(),
  }),
  z.object({ operation: z.literal('preview'), input: selection }),
  z.object({ operation: z.literal('send'), input: approval }),
  z.object({
    operation: z.literal('pickup'),
    input: z.object({
      listId: z.string(),
      approved: z.literal(true),
      pickup: z.string().datetime(),
      version: z.string().datetime(),
      taskVersion: z.string().datetime(),
    }),
  }),
]);
const headers = { 'Cache-Control': 'private, no-store' };
function fail(e: unknown) {
  if (e instanceof ExecuteError) return Response.json({ error: e.message }, { status: e.status, headers });
  if (e instanceof z.ZodError || e instanceof SyntaxError)
    return Response.json({ error: 'Check your selection and try again.' }, { status: 400, headers });
  return jsonError(e);
}
export async function GET(req: Request) {
  try {
    return Response.json(
      await snapshot((await requireUser()).id, new URL(req.url).searchParams.get('list') || ''),
      { headers },
    );
  } catch (e) {
    return fail(e);
  }
}
export async function POST(req: Request) {
  try {
    const user = await requireUser();
    if (!req.headers.get('content-type')?.startsWith('application/json'))
      throw new ExecuteError('JSON required.', 415);
    const cmd = command.parse(await req.json());
    switch (cmd.operation) {
      case 'schedule': {
        const { ids, newEvents } = await schedule(user.id, cmd.input, cmd.allowScheduleConflict);
        if (!newEvents.length)
          return Response.json({ ids, message: 'Opened the existing shopping trip.' }, { headers });
        if (simulationEnabled())
          return Response.json(
            { ids, message: 'Simulated trip saved on your NexDo staging calendar.' },
            { headers },
          );
        const pushed = await pushEventToExternal(user.id, newEvents, { skipPushed: true });
        return Response.json({ ids, message: calendarPushMessage(pushed) }, { headers });
      }
      case 'preview':
        return Response.json(await preview(user.id, cmd.input), { headers });
      case 'send':
        return Response.json(await send(user.id, cmd.input), { headers });
      case 'pickup': {
        const eventId = await applyPickup(
          user.id,
          cmd.input.listId,
          cmd.input.pickup,
          cmd.input.version,
          cmd.input.taskVersion,
        );
        if (simulationEnabled())
          return Response.json({ message: 'Staging pickup time updated.' }, { headers });
        return Response.json(
          { message: calendarPushMessage(await pushEventToExternal(user.id, eventId), 'updated') },
          { headers },
        );
      }
    }
  } catch (e) {
    return fail(e);
  }
}
