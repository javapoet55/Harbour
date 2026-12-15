import { healthRoute } from '@/server/health/telemetry';
import { NextResponse } from 'next/server';
import { requireUser } from '@/server/auth';
import { prisma } from '@/server/db';
import { clearSession } from '@/server/session';
import { revokeAppleIdentity } from '@/server/apple-auth';
import { revokeEmail } from '@/server/moments/email';
import { jsonError } from '@/lib/http';

async function healthHandlerDELETE() {
  try {
    const user = await requireUser();
    if (await prisma.deliveryPlan.count({where:{draft:{moment:{userId:user.id}},status:'SENDING'}})) return NextResponse.json({error:'A wish is being submitted. Wait for its status before deleting your account.'},{status:409});
    if (await prisma.executeEmailDraft.count({where:{task:{userId:user.id},status:'SENDING',updatedAt:{gt:new Date(Date.now()-10*60000)}}})) return NextResponse.json({error:'An Execute email is being submitted. Wait before deleting your account.'},{status:409});
    await revokeEmail(user.id);
    const apple = await prisma.authIdentity.findFirst({ where: { userId: user.id, provider: 'apple' } });
    if (apple?.refreshToken) await revokeAppleIdentity(apple.refreshToken);
    await prisma.user.delete({ where: { id: user.id } });
    await clearSession();
    return NextResponse.json({ ok: true });
  } catch (error) {
    return jsonError(error);
  }
}


export const DELETE = healthRoute('DELETE /api/account', healthHandlerDELETE);
