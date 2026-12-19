import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { prisma } from '@/server/db';
import { encryptCredential, decryptCredential } from '@/lib/credentials';
import { observedFetch } from '@/server/health/telemetry';
import { z } from 'zod';

export const providers = ['gmail', 'outlook'] as const;
export type MailProvider = typeof providers[number];
export class ExecuteError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}
export function enabled() { return process.env.NEXDO_EXECUTE_EMAIL_ENABLED === 'true'; }
export function sharedGmailClient() {
  return process.env.EXECUTE_GMAIL_USE_MOMENTS === 'true';
}
function config(provider: MailProvider) {
  const prefix = provider === 'gmail' ? (sharedGmailClient() ? 'MOMENTS_GOOGLE' : 'EXECUTE_GMAIL') : 'EXECUTE_OUTLOOK';
  return {
    client: process.env[prefix + '_CLIENT_ID'], secret: process.env[prefix + '_CLIENT_SECRET'],
    redirect: process.env[prefix + '_REDIRECT_URI'],
    authorize: provider === 'gmail' ? 'https://accounts.google.com/o/oauth2/v2/auth' : 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
    token: provider === 'gmail' ? 'https://oauth2.googleapis.com/token' : 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: provider === 'gmail' ? 'openid email https://www.googleapis.com/auth/gmail.send' : 'openid email offline_access User.Read Mail.Send',
  };
}
export function configured(provider: MailProvider) {
  const c = config(provider);
  return enabled() && !!(c.client && c.secret && c.redirect);
}
function requireConfig(provider: MailProvider) {
  if (!configured(provider)) throw new ExecuteError('This email provider is not configured yet.', 503);
  const c = config(provider);
  return { ...c, client: c.client!, secret: c.secret!, redirect: c.redirect! };
}
function seal(payload: object) { return encryptCredential(JSON.stringify(payload))!; }
function unseal(value: string) {
  if (!value.startsWith('v1.')) throw new ExecuteError('Connection expired.');
  try { return JSON.parse(decryptCredential(value)!) as Record<string, unknown>; }
  catch { throw new ExecuteError('Connection expired.'); }
}
type WebFlow = { task?: string; list?: string; nonce: string; userId: string };
export function webFlow(provider: MailProvider, state: string) {
  const data = unseal(state);
  if (data.purpose !== 'execute-email-state' || data.provider !== provider)
    throw new ExecuteError('Invalid connection.');
  return data.web as WebFlow | undefined;
}
export async function startConnect(userId: string, provider: MailProvider, web?: WebFlow) {
  const c = requireConfig(provider);
  const id = randomUUID(), verifier = randomBytes(48).toString('base64url');
  await prisma.executeEmailOAuth.deleteMany({where:{userId,expiresAt:{lt:new Date()}}});
  await prisma.executeEmailOAuth.create({data:{id,userId,provider,verifier:encryptCredential(verifier)!,expiresAt:new Date(Date.now()+600000)}});
  const state = seal({purpose:'execute-email-state',id,provider,web});
  const params = new URLSearchParams({client_id:c.client,redirect_uri:c.redirect,response_type:'code',scope:c.scope,state,
    code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256',prompt:'consent'});
  if (provider === 'gmail') params.set('access_type','offline');
  return c.authorize+'?'+params;
}
type Token = {access_token?:string;refresh_token?:string;scope?:string};
async function token(provider: MailProvider, params: Record<string,string>) {
  const c = requireConfig(provider);
  const response = await observedFetch(c.token,{method:'POST',signal:AbortSignal.timeout(12000),
    body:new URLSearchParams({client_id:c.client,client_secret:c.secret,...params})});
  if (!response.ok) throw new ExecuteError(response.status>=500||response.status===429?'Email provider temporarily unavailable.':'Reconnect your email account.',response.status>=500||response.status===429?503:409);
  const t = await response.json() as Token;
  if (!t.access_token) throw new ExecuteError('Email authorization failed.',409);
  return t as Token & {access_token:string};
}
export async function finishConnect(provider: MailProvider, code:string, state:string) {
  const c = requireConfig(provider), data = unseal(state);
  if (data.purpose!=='execute-email-state'||data.provider!==provider||typeof data.id!=='string') throw new ExecuteError('Invalid connection.');
  const flow = await prisma.executeEmailOAuth.findUnique({where:{id:data.id}});
  if (!flow||flow.provider!==provider||flow.expiresAt<=new Date()) throw new ExecuteError('Connection expired.');
  const claim = await prisma.executeEmailOAuth.updateMany({where:{id:flow.id,state:'PENDING',expiresAt:{gt:new Date()}},data:{state:'CLAIMED'}});
  if (claim.count!==1) throw new ExecuteError('Connection already used.');
  const t = await token(provider,{grant_type:'authorization_code',code,redirect_uri:c.redirect,code_verifier:decryptCredential(flow.verifier)!});
  const needed = provider==='gmail'?'https://www.googleapis.com/auth/gmail.send':'mail.send';
  if (!t.refresh_token||!t.scope?.split(/\s+/).some(scope=>scope.toLowerCase()===needed||scope.toLowerCase().endsWith('/'+needed))) throw new ExecuteError('Approve email sending and offline access.');
  const p = await observedFetch(provider==='gmail'?'https://openidconnect.googleapis.com/v1/userinfo':'https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName',
    {headers:{Authorization:'Bearer '+t.access_token},signal:AbortSignal.timeout(12000)});
  if (!p.ok) throw new ExecuteError('Could not verify the sending account.');
  const profile = await p.json() as {email?:string;email_verified?:boolean;mail?:string;userPrincipalName?:string};
  const sender = z.email().safeParse(provider==='gmail'&&profile.email_verified?profile.email:provider==='outlook'?(profile.mail||profile.userPrincipalName):null);
  if (!sender.success) throw new ExecuteError('Could not verify the sending account.');
  return seal({purpose:'execute-email-ticket',id:flow.id,userId:flow.userId,provider,email:sender.data,refresh:t.refresh_token});
}
export async function confirmConnect(userId:string,ticket:string) {
  const data=unseal(ticket);
  if(data.purpose!=='execute-email-ticket'||data.userId!==userId||typeof data.id!=='string'||typeof data.email!=='string'||typeof data.refresh!=='string'||!providers.includes(data.provider as MailProvider)) throw new ExecuteError('Connection belongs to a different account or expired.',403);
  const provider=data.provider as MailProvider;
  const id=data.id,email=data.email,refreshToken=encryptCredential(data.refresh)!,connectionKey=randomUUID();
  await prisma.$transaction(async tx=>{
    const claim=await tx.executeEmailOAuth.updateMany({where:{id,userId,provider,state:'CLAIMED',expiresAt:{gt:new Date()}},data:{state:'CONFIRMED',verifier:''}});
    if(claim.count!==1) throw new ExecuteError('Connection expired or already used.',409);
    if(await tx.executeEmailDraft.count({where:{task:{userId},provider,status:'SENDING'}})) throw new ExecuteError('An email is being submitted. Try again later.',409);
    await tx.executeEmailAccount.upsert({where:{userId_provider:{userId,provider}},create:{userId,provider,email,refreshToken,connectionKey},update:{email,refreshToken,connectionKey}});
  }, {isolationLevel:'Serializable'});
}
export type Submission = {status:'ACCEPTED'|'FAILED'|'UNCERTAIN';receipt?:string;message:string};
export async function submitEmail(input:{userId:string;provider:MailProvider;connectionKey:string;recipient:string;subject:string;body:string;id:string;shoppingReview?:string;taskVersion?:string}):Promise<Submission> {
  const account=await prisma.executeEmailAccount.findUnique({where:{userId_provider:{userId:input.userId,provider:input.provider}}});
  if(!account||account.connectionKey!==input.connectionKey) return {status:'FAILED',message:'Sender connection changed. Review and approve again.'};
  let access:string;
  try {
    const t=await token(input.provider,{grant_type:'refresh_token',refresh_token:decryptCredential(account.refreshToken)!});
    access=t.access_token;
    const rotation=await prisma.executeEmailAccount.updateMany({where:{id:account.id,connectionKey:input.connectionKey},data:{refreshToken:t.refresh_token?encryptCredential(t.refresh_token)!:account.refreshToken}});
    if(rotation.count!==1)return {status:'FAILED',message:'Sender disconnected. Nothing was submitted.'};
  } catch {return {status:'FAILED',message:'Could not authorize sender. Reconnect or try again.'};}
  try {
    const activeTask = {userId:input.userId,deletedAt:null,status:{notIn:['COMPLETED','CANCELLED']}};
    // OAuth refresh may take seconds. Bind the final check to the reviewed
    // revision and payload, including any edits approved by the user.
    if (!input.shoppingReview && !input.taskVersion)
      return {status:'FAILED',message:'Missing task revision. Review the draft again.'};
    const claimed = input.shoppingReview
      ? await prisma.shoppingTrip.findFirst({
          where:{listId:input.id,reviewHash:input.shoppingReview,submission:'SENDING',channel:input.provider,
            recipient:input.recipient,list:{userId:input.userId,completedAt:null},task:activeTask,event:{deletedAt:null}},
          select:{listId:true}
        })
      : await prisma.executeEmailDraft.findFirst({
          where:{id:input.id,status:'SENDING',provider:input.provider,sender:account.email,connectionKey:input.connectionKey,
            taskVersion:input.taskVersion,recipient:input.recipient,subject:input.subject,body:input.body,
            task:{...activeTask,updatedAt:new Date(input.taskVersion!)}},select:{id:true}
        });
    if(!claimed)return {status:'FAILED',message:'Task or approval is no longer active. Nothing was submitted.'};
    const gmail=input.provider==='gmail';
    const encodedWords:string[]=[];let chunk='';for(const char of input.subject){if(Buffer.byteLength(chunk+char)>42){encodedWords.push('=?UTF-8?B?'+Buffer.from(chunk).toString('base64')+'?=');chunk='';}chunk+=char;}if(chunk)encodedWords.push('=?UTF-8?B?'+Buffer.from(chunk).toString('base64')+'?=');
    const raw=['To: '+input.recipient,'Subject: '+encodedWords.join('\r\n '),'Message-ID: <'+input.id+'@nexdo.local>','MIME-Version: 1.0','Content-Type: text/plain; charset=UTF-8','Content-Transfer-Encoding: base64','',...(Buffer.from(input.body).toString('base64').match(/.{1,76}/g)??[])].join('\r\n');
    const payload=gmail?{raw:Buffer.from(raw).toString('base64url')}:{message:{subject:input.subject,body:{contentType:'Text',content:input.body},toRecipients:[{emailAddress:{address:input.recipient}}]},saveToSentItems:true};
    const response=await observedFetch(gmail?'https://gmail.googleapis.com/gmail/v1/users/me/messages/send':'https://graph.microsoft.com/v1.0/me/sendMail',{method:'POST',signal:AbortSignal.timeout(20000),headers:{Authorization:'Bearer '+access,'Content-Type':'application/json'},body:JSON.stringify(payload)});
    if(response.status===429||[400,401,403,404,413,422].includes(response.status))return {status:'FAILED',message:'Provider rejected the submission. Review and retry if appropriate.'};
    if(gmail&&response.ok){const result=await response.json() as {id?:string};if(result.id)return {status:'ACCEPTED',receipt:result.id,message:'Gmail accepted the email. Delivery is not verified.'};}
    if(!gmail&&response.status===202)return {status:'ACCEPTED',message:'Outlook accepted the email for processing. Delivery is not verified.'};
    return {status:'UNCERTAIN',message:'Check Sent mail before taking further action. NexDo will not retry automatically.'};
  }catch{return {status:'UNCERTAIN',message:'Submission outcome is unknown. Check Sent mail; NexDo will not retry.'};}
}
