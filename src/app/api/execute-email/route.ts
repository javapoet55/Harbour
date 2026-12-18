import { z } from 'zod';
import { requireUser } from '@/server/auth';
import { jsonError } from '@/lib/http';
import { healthRoute } from '@/server/health/telemetry';
import { approvalInput, generateInput, approveAndSend, generateEmail, emailSnapshot, disconnect } from '@/server/execute-email/service';
import { confirmConnect, startConnect, providers, ExecuteError } from '@/server/execute-email/provider';
const headers={'Cache-Control':'private, no-store'};
const command=z.discriminatedUnion('operation',[
  z.object({operation:z.literal('connect'),provider:z.enum(providers)}),
  z.object({operation:z.literal('confirm'),ticket:z.string().min(1).max(16000)}),
  z.object({operation:z.literal('disconnect'),provider:z.enum(providers)}),
  z.object({operation:z.literal('generate'),input:generateInput}),
  z.object({operation:z.literal('send'),input:approvalInput}),
]);
function failure(error:unknown){
  if(error instanceof ExecuteError)return Response.json({error:error.message},{status:error.status,headers});
  if(error instanceof z.ZodError||error instanceof SyntaxError)return Response.json({error:'Check email fields and approval.'},{status:400,headers});
  return jsonError(error);
}
export async function GET(req:Request){
  try{const user=await requireUser();const taskId=new URL(req.url).searchParams.get('taskId')??undefined;return Response.json(await emailSnapshot(user.id,taskId),{headers});}catch(e){return failure(e);}
}
export const POST=healthRoute('/api/execute-email',async function executeEmailPost(req:Request){
  try{
    const user=await requireUser();
    const raw=await req.text();if(raw.length>40000)throw new ExecuteError('Request too large.',413);
    const cmd=command.parse(JSON.parse(raw));
    switch(cmd.operation){
      case 'connect':return Response.json({url:await startConnect(user.id,cmd.provider)},{headers});
      case 'confirm':await confirmConnect(user.id,cmd.ticket);return Response.json({ok:true},{headers});
      case 'disconnect':await disconnect(user.id,cmd.provider);return Response.json({ok:true},{headers});
      case 'generate':return Response.json(await generateEmail(user,cmd.input),{headers});
      case 'send':return Response.json(await approveAndSend(user.id,cmd.input),{headers});
    }
  }catch(e){return failure(e);}
});
