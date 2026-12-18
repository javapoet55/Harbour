import type { NextRequest } from 'next/server';
import { executeCallback } from '@/server/execute-email/callback';

export async function GET(req: NextRequest, ctx: { params: Promise<{ provider: string }> }) {
  return executeCallback(req, (await ctx.params).provider);
}
