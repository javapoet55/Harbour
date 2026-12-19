import { blockedInput, blockedResponse } from '@/lib/prompt-policy';
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { requireUser } from '@/server/auth';
import { generateAssistantPrompts } from '@/server/assistant-prompts';
import { jsonError } from '@/lib/http';
import { healthRoute } from '@/server/health/telemetry';

const requestSchema = z.object({ question: z.string().max(4000).optional(), answer: z.string().max(6000).optional(), page: z.string().max(200).optional() });

async function handler(req: Request) {
  try {
    const user = await requireUser();
    const parsed = requestSchema.safeParse(await req.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid prompt context' }, { status: 400 });
    if (blockedInput(parsed.data)) return blockedResponse();
    const prompts = await generateAssistantPrompts(user.id, user.timeZone, parsed.data);
    return NextResponse.json({ prompts }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) { return jsonError(error); }
}

export const POST = healthRoute('POST /api/assistant/prompts', handler);
