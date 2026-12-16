import { expect, it } from 'vitest';
import { prisma } from './db';

it('enforces a shared topic claim per six-hour window in the database',async()=>{
  const day='2099-01-01',category=crypto.randomUUID();
  try{
    await prisma.listenDiscoveryRun.createMany({data:[0,6,12,18].map(windowHour=>({day,category,windowHour}))});
    await expect(prisma.listenDiscoveryRun.create({data:{day,category,windowHour:6}})).rejects.toMatchObject({code:'P2002'});
    expect(await prisma.listenDiscoveryRun.count({where:{day,category}})).toBe(4);
  }finally{await prisma.listenDiscoveryRun.deleteMany({where:{day,category}});}
});
