import { healthRoute } from '@/server/health/telemetry';
import { refundAiQuota, takeAiQuota } from '@/server/ai-quota';
import { NextResponse } from 'next/server';
import { requireUser } from '@/server/auth';
import { runConversationalAgent } from '@/server/conversational-agent';
import { jsonError } from '@/lib/http';
import { assistantRequestSchema } from '@/lib/executive-contract';
import { detectPolicyViolation, blockedAssistantTurn, sanitizeAssistantOutput } from '@/lib/llm-guard';

async function healthHandlerPOST(req: Request) {
  try {
    const user = await requireUser();
    const expectedOwner = req.headers?.get('x-nexdo-owner');
    if (expectedOwner && expectedOwner !== user.id) return Response.json({ error: 'Account changed. Refresh and try again.' }, { status: 409 });
    const parsed = assistantRequestSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: parsed.error.issues[0].message }, { status: 400 });
    const { transcript, confirmActionId, rejectActionId, contextActionId } = parsed.data;
    const requestedTranscript = transcript || (rejectActionId ? 'no' : 'yes');
    // Context can make a short follow-up meaningful. It never exempts restricted topics.
    const violation = detectPolicyViolation(requestedTranscript);
    const continuation = confirmActionId || rejectActionId || contextActionId;
    if (violation && (!continuation || violation.category !== 'common_question')) {
      return NextResponse.json({ ...blockedAssistantTurn(requestedTranscript, violation.category), voiceEnabled: false },
        { headers: { 'Cache-Control': 'private, no-store' } });
    }

    // Questions, including follow-ups, use quota. Confirmations and rejections are free.
    const asking = !confirmActionId && !rejectActionId;
    if (asking) await takeAiQuota(user, 'assistant');
    let turn;
    try {
      turn = await runConversationalAgent(user.id, requestedTranscript, confirmActionId, rejectActionId, contextActionId);
    } catch (agentError) {
      if (asking && agentError instanceof Error && /OpenAI|structured plan/.test(agentError.message)) await refundAiQuota(user, 'assistant');
      throw agentError;
    }
    const safeTurn = sanitizeAssistantOutput({ transcript: requestedTranscript, spoken: turn.spoken, visual: turn.visual, confirmation: turn.confirmation, contextActionId: turn.contextActionId, executive: turn.executive });
    return NextResponse.json({ voiceEnabled: user.preference?.voiceEnabled ?? true, ...safeTurn }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (err) {
    if (err instanceof Error && err.message === 'CALENDAR_UNAVAILABLE') return NextResponse.json({ error: 'Your calendar could not be refreshed. No task changes were applied. Reconnect or synchronize your calendar, then ask again.' }, { status: 409 });
    if (err instanceof Error && ['STALE_AGENT_PLAN', 'STALE_REPLAN'].includes(err.message)) {
      return NextResponse.json({ error: 'Your tasks, calendar, or available time changed. Please ask again for a fresh plan.' }, { status: 409 });
    }
    if (err instanceof Error && (/OpenAI|structured plan/.test(err.message))) {
      return NextResponse.json({ error: 'The conversational planner is temporarily unavailable. No changes were made.' }, { status: 502 });
    }
    return jsonError(err);
  }
}

export const POST = healthRoute('POST /api/assistant', healthHandlerPOST);
