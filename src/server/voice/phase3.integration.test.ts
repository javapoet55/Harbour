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

it('leaves the original event intact and saves a different slot only once', async () => {
  const user = await prisma.user.create({ data: { name: 'Voice QA', email: randomUUID() + '@example.test',
    passwordHash: 'unused', timeZone: 'America/Los_Angeles' } });
  try {
    const session = randomUUID();
    const create = (id: string, hour: string, override = false) =>
      executeVoiceTool(user.id, session, id, 'create_calendar_event', {
        title: 'Go for shopping', location: 'Market', notes: 'Bring bags',
        startAt: '2099-01-12T' + hour + ':00:00-08:00', endAt: '2099-01-12T' + hour + ':30:00-08:00',
        allowScheduleConflict: override,
      });
    expect(await create(randomUUID(), '16')).toMatchObject({ success: true });
    const where = { userId: user.id, deletedAt: null };
    const original = await prisma.calendarEvent.findFirstOrThrow({ where });
    for (const override of [false, true]) {
      expect(await create(randomUUID(), '16', override)).toMatchObject({ success: false, duplicate: true });
    }
    expect(await prisma.calendarEvent.count({ where })).toBe(1);
    expect(await create(randomUUID(), '17')).toMatchObject({ success: true });
    const rows = await prisma.calendarEvent.findMany({ where, orderBy: { startAt: 'asc' } });
    expect(rows).toHaveLength(2);
    expect(rows[0]).toEqual(original);
    expect(rows[1]).toMatchObject({ title: original.title, location: original.location, notes: original.notes,
      startAt: new Date(+original.startAt + 3600000), endAt: new Date(+original.endAt + 3600000) });
  } finally {
    await prisma.user.delete({ where: { id: user.id } });
  }
});
