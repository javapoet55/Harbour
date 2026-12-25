import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { prisma } from '@/server/db';
import { executeVoiceTool } from './tools';

vi.mock('@/server/calendar-sync', () => ({
  pushTaskToExternal: vi.fn(),
  pushEventToExternal: vi.fn(async () => ({ status: 'not_connected', total: 0, succeeded: 0 })),
}));

it.each(['create_task','create_calendar_event'])('one %s across simultaneous equivalent requests and independent accounts', async name => {
  const createUser = () => prisma.user.create({ data: { name: 'Voice QA', email: randomUUID() + '@example.test', passwordHash: 'unused', timeZone: 'America/Los_Angeles' } });
  const user = await createUser(), other = await createUser();
  try {
    const event = name === 'create_calendar_event';
    const run = (id:string, title:string) => executeVoiceTool(id,randomUUID(),randomUUID(),name,{
      title, allowScheduleConflict:true, ...(event ? { startAt:'2099-10-03T20:00:00Z', endAt:'2099-10-03T20:30:00Z', notes:'',location:'' } :
        { scheduledAt:'2099-10-03T20:00:00Z', durationMin:30 })
    });
    const requests = await Promise.all([run(user.id,'Haircut'),run(user.id,'Hair cut appointment')]);
    expect(requests.filter(r => r.success)).toHaveLength(1);
    expect(requests).toContainEqual(expect.objectContaining({duplicate:true}));
    expect(await run(other.id,'Haircut')).toMatchObject({success:true});
    const where = {userId:user.id};
    expect(event ? await prisma.calendarEvent.count({where}) : await prisma.task.count({where})).toBe(1);
  } finally {
    await prisma.user.deleteMany({where:{id:{in:[user.id,other.id]}}});
  }
});
