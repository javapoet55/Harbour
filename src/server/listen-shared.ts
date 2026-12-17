import { prisma } from './db';
import { blockedInput } from '@/lib/prompt-policy';

export class RecordingBusy extends Error {}

// One producer per exact public script input. Playback continues to use each
// listener's own DailyClip row and authorization, never a shared URL.
export async function acquireRecording(lease:string, sharedKey:string) {
  const db=prisma.dailyClip;
  // An interrupted publisher may leave a stale lease. Fence it before takeover.
  await db.updateMany({where:{sharedKey,transcript:null,until:{lt:new Date()}},
    data:{sharedKey:null,lease:null,until:null}});
  const found=await db.findUnique({where:{sharedKey},select:{wav:true,transcript:true}});
  if(found){
    if(!found.wav || !found.transcript) throw new RecordingBusy();
    if(blockedInput(found.transcript))throw Error('Restricted recording');
    return {wav:new Uint8Array(found.wav),transcript:found.transcript,seconds:(found.wav.length-44)/48000};
  }
  try {
    const won=await db.updateMany({where:{lease,transcript:null},data:{sharedKey}});
    if(!won.count)throw new RecordingBusy();
  } catch(e) {
    if((e as {code?:string}).code==='P2002')throw new RecordingBusy();
    throw e;
  }
}
