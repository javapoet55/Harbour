import { finishConnect, providers, type MailProvider } from '@/server/execute-email/provider';
export async function GET(req:Request,ctx:{params:Promise<{provider:string}>}){
  let location='nexdo://execute-email?status=error';
  try{
    const provider=(await ctx.params).provider as MailProvider;
    const params=new URL(req.url).searchParams;
    const code=params.get('code'),state=params.get('state');
    if(providers.includes(provider)&&code&&state&&!params.has('error')){
      const ticket=await finishConnect(provider,code,state);
      location='nexdo://execute-email?status=confirm&ticket='+encodeURIComponent(ticket);
    }
  }catch{/* Never expose provider response, credentials or codes. */}
  return new Response(null,{status:303,headers:{Location:location,'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}});
}
