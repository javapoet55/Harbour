import { expect, it } from 'vitest';
import { prisma } from './db';

it('permanently deletes the owner episode, transcript and audio via the database cascade', async ()=>{
  const owner=await prisma.user.create({data:{name:'Listen owner',email:'listen-'+crypto.randomUUID()+'@example.test',passwordHash:'test'}});
  const other=await prisma.user.create({data:{name:'Other owner',email:'listen-'+crypto.randomUUID()+'@example.test',passwordHash:'test'}});
  try {
    const episode=await prisma.listenEpisode.create({data:{
      userId:owner.id,requestId:crypto.randomUUID(),title:'Test episode',language:'English',format:'Single narrator',minutes:2,
      parts:{create:[{sequence:0,speaker:'A',words:'Test transcript',page:1,audio:Buffer.from('test audio'),ready:true}]},
    }});
    expect((await prisma.listenEpisode.deleteMany({where:{userId:other.id,id:episode.id}})).count).toBe(0);
    expect(await prisma.listenPart.count({where:{episodeId:episode.id}})).toBe(1);
    expect((await prisma.listenEpisode.deleteMany({where:{userId:owner.id,id:episode.id}})).count).toBe(1);
    expect(await prisma.listenEpisode.findUnique({where:{id:episode.id}})).toBeNull();
    expect(await prisma.listenPart.count({where:{episodeId:episode.id}})).toBe(0);
  } finally {
    await prisma.user.deleteMany({where:{id:{in:[owner.id,other.id]}}});
  }
});
