import { z } from 'zod';
import { requireUser } from '@/server/auth';
import { explainExecutiveTurn } from '@/server/executive-companion';
import { explainExecutiveRecommendation } from '@/server/conversational-agent';
import { blockedInput } from '@/lib/prompt-policy';
import { detectPolicyViolation } from '@/lib/llm-guard';
import { jsonError } from '@/lib/http';
import { healthRoute } from '@/server/health/telemetry';

const input = z.object({ contextActionId: z.string().min(1).max(100) });

/** The optional explanation for an answer that has already been returned. Free: it belongs to that question. */
export const POST = healthRoute('POST /api/assistant/explanation', async (req: Request) => {
  try {
    const user = await requireUser();
    const expectedOwner = req.headers.get('x-nexdo-owner');
    if (expectedOwner && expectedOwner !== user.id) return Response.json({ error: 'Account changed. Refresh and try again.' }, { status: 409 });
    const parsed = input.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return Response.json({ error: 'Invalid answer.' }, { status: 400 });
    const text = await explainExecutiveTurn(user.id, parsed.data.contextActionId, explainExecutiveRecommendation);
    // The same output screening as the answer itself.
    const explanation = text && !detectPolicyViolation(text) && !blockedInput(text) ? text : null;
    return Response.json({ explanation }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) { return jsonError(error); }
});
