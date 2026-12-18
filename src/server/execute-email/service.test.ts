import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks=vi.hoisted(()=>{
  const db={task:{findFirst:vi.fn()},executeEmailDraft:{findUnique:vi.fn(),updateMany:vi.fn()},executeEmailAccount:{findUnique:vi.fn()},$transaction:vi.fn()};
  return {db,submit:vi.fn()};
});
vi.mock('@/server/db',()=>({prisma:mocks.db}));
vi.mock('./provider',()=>({
  providers:['gmail','outlook'],enabled:()=>true,configured:()=>true,submitEmail:mocks.submit,
  ExecuteError:class extends Error{constructor(message:string,readonly status=400){super(message);}},
}));
vi.mock('@/server/ai-quota',()=>({takeAiQuota:vi.fn(),refundAiQuota:vi.fn()}));
import { approvalInput, approveAndSend } from './service';
const stamp=new Date('2026-12-14T20:00:00Z');
const task={id:'task',userId:'u1',updatedAt:stamp,status:'PLANNED'};
const draft={id:'d1',taskId:'task',taskVersion:stamp.toISOString(),updatedAt:stamp,status:'READY',recipient:'john@example.com'};
const input={taskId:'task',draftId:'d1',revision:stamp.toISOString(),provider:'gmail' as const,connectionKey:'key',sender:'owner@example.com',recipient:'john@example.com',subject:'Follow up',body:'Hi John, any updates?',approved:true as const};
beforeEach(()=>{
  vi.resetAllMocks();
  mocks.db.$transaction.mockImplementation(async fn=>fn(mocks.db));
  mocks.db.task.findFirst.mockResolvedValue(task);
  mocks.db.executeEmailDraft.findUnique.mockResolvedValue(draft);
  mocks.db.executeEmailDraft.updateMany.mockResolvedValue({count:1});
  mocks.db.executeEmailAccount.findUnique.mockResolvedValue({email:input.sender,connectionKey:'key'});
  mocks.submit.mockResolvedValue({status:'ACCEPTED',receipt:'receipt',message:'Accepted'});
});
describe('Execute email approval',()=>{
  it('rejects missing approval, invalid address and newline injection',()=>{
    expect(approvalInput.safeParse({...input,approved:false}).success).toBe(false);
    expect(approvalInput.safeParse({...input,recipient:'john@example.com\r\nBcc: other@example.com'}).success).toBe(false);
    expect(approvalInput.safeParse({...input,subject:'Hello\nBcc: other@example.com'}).success).toBe(false);
  });
  it('uses exactly approved content and owner-scoped account',async()=>{
    await approveAndSend('u1',input);
    expect(mocks.db.task.findFirst).toHaveBeenCalledWith({where:{id:'task',userId:'u1',deletedAt:null}});
    expect(mocks.submit).toHaveBeenCalledWith(expect.objectContaining({userId:'u1',recipient:input.recipient,subject:input.subject,body:input.body,connectionKey:'key'}));
    expect(mocks.db.executeEmailDraft.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({status:'ACCEPTED',providerReceipt:'receipt'})}));
  });
  it.each(['SENDING','ACCEPTED','UNCERTAIN'])('never re-submits %s',async status=>{
    mocks.db.executeEmailDraft.findUnique.mockResolvedValue({...draft,status});
    await approveAndSend('u1',input);
    expect(mocks.submit).not.toHaveBeenCalled();
  });
  it('does not send on lost claim, stale task, or changed sender',async()=>{
    mocks.db.executeEmailDraft.updateMany.mockResolvedValueOnce({count:0});
    await expect(approveAndSend('u1',input)).rejects.toThrow();
    mocks.db.task.findFirst.mockResolvedValueOnce({...task,updatedAt:new Date(stamp.getTime()+1000)});
    await expect(approveAndSend('u1',input)).rejects.toThrow();
    await expect(approveAndSend('u1',{...input,sender:'other@example.com'})).rejects.toThrow();
    expect(mocks.submit).not.toHaveBeenCalled();
  });
  it('persists uncertain outcomes when the transport throws and never retries the claim',async()=>{
    mocks.submit.mockRejectedValueOnce(new Error('connection lost'));
    await approveAndSend('u1',input);
    expect(mocks.db.executeEmailDraft.updateMany).toHaveBeenCalledWith(expect.objectContaining({data:expect.objectContaining({status:'UNCERTAIN',sentAt:null})}));
    mocks.db.executeEmailDraft.findUnique.mockResolvedValue({...draft,status:'UNCERTAIN'});
    await approveAndSend('u1',input);
    expect(mocks.submit).toHaveBeenCalledTimes(1);
  });
  it('refuses tasks not owned by the caller',async()=>{
    mocks.db.task.findFirst.mockResolvedValueOnce(null);
    await expect(approveAndSend('u2',input)).rejects.toThrow('NOT_FOUND');
    expect(mocks.submit).not.toHaveBeenCalled();
  });
});
