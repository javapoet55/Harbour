import {randomUUID,randomBytes,createHash} from 'node:crypto';
import {Prisma} from '@/generated/prisma';
import {prisma} from '@/server/db';
import {z} from 'zod';
import {listInput,nextShoppingDate,parseShopping} from './domain';
import {nextWeekly} from './email-domain';
import {MomentError} from '@/server/moments/domain';
import {recommendShoppingAlternatives} from './alternatives';
const include={items:{orderBy:{sortOrder:'asc' as const}}};
const order=[{date:'desc' as const},{createdAt:'desc' as const}];
type Db=Prisma.TransactionClient;
type ItemInput=z.infer<typeof listInput>['items'][number];

/**
 * Lists without their photos, which are most of a list's size. A photo left out is named instead:
 * `imageRef` on the item, `logoRef` on the list. Only for clients that ask, since others expect photos inline.
 * 'logos' leaves the store logo in, for the phones, which draw it beside each list.
 */
export type Light=boolean|'logos';
async function lightLists(db:Db,where:Prisma.ShoppingListWhereInput,light:Light,take=200){
 const inline=light==='logos';
 const lists=await db.shoppingList.findMany({where,omit:{storeLogoData:!inline},include:{items:{omit:{imageData:true},orderBy:{sortOrder:'asc'}}},orderBy:order,take});
 const ids=lists.map(l=>l.id);
 const photos=new Set((await db.shoppingItem.findMany({where:{listId:{in:ids},imageData:{not:null}},select:{id:true}})).map(i=>i.id));
 const logos=new Set(inline?[]:(await db.shoppingList.findMany({where:{id:{in:ids},storeLogoData:{not:null}},select:{id:true}})).map(l=>l.id));
 return lists.map(l=>({...l,...(logos.has(l.id)?{logoRef:l.id}:{}),items:l.items.map(i=>photos.has(i.id)?{...i,imageRef:i.id}:i)}));
}
/** The list as the client wants it: whole, or without photos. */
type FullList=Prisma.ShoppingListGetPayload<{include:{items:true}}>;
export async function savedList(db:Db,id:string,light:Light):Promise<FullList|null>{
 return light?((await lightLists(db,{id},light,1))[0] as unknown as FullList|undefined)??null:db.shoppingList.findUnique({where:{id},include});
}
/** The photos a light list left out: every item's, or only the store logo. */
export async function shoppingPhotos(userId:string,id:string,logoOnly=false){
 const list=await prisma.shoppingList.findFirst({where:{id,userId},select:{storeLogoData:true,...(logoOnly?{}:{items:{where:{imageData:{not:null}},select:{id:true,imageData:true}}})}});
 if(!list)throw new MomentError('List not found.',404);
 return list;
}
/** Photos named by reference, from this person's own lists only. */
async function referencedPhotos(db:Db,userId:string,items:ItemInput[]){
 const refs=items.flatMap(i=>i.imageData===undefined&&i.imageRef?[i.imageRef]:[]);
 if(!refs.length)return new Map<string,string|null>();
 return new Map((await db.shoppingItem.findMany({where:{id:{in:refs},list:{userId}},select:{id:true,imageData:true}})).map(i=>[i.id,i.imageData]));
}
async function referencedLogo(db:Db,userId:string,data:{storeLogoData?:string|null;logoRef?:string}){
 if(data.storeLogoData!==undefined||!data.logoRef)return undefined;
 return (await db.shoppingList.findFirst({where:{id:data.logoRef,userId},select:{storeLogoData:true}}))?.storeLogoData;
}
export async function shoppingLists(userId:string){return prisma.shoppingList.findMany({where:{userId},include,orderBy:order,take:200});}
export async function shoppingListsLight(userId:string,light:Light=true){return lightLists(prisma,{userId},light);}
export async function shoppingAction(userId:string,raw:unknown,idempotencyKey?:string){
 const p=z.object({operation:z.enum(['create','save','check','delete','complete','share','revoke','parse','alternatives']),id:z.string().optional(),revision:z.number().int().nonnegative().optional(),input:z.unknown().optional(),light:z.union([z.boolean(),z.literal('logos')]).default(false)}).parse(raw);
 const light=p.light;
 if(p.operation==='parse'){const {text}=z.object({text:z.string().min(1).max(12000)}).parse(p.input);return {items:parseShopping(text).map(i=>({...i,id:randomUUID()}))};}
 if(p.operation==='alternatives'){
  const input=z.object({name:z.string().trim().min(1).max(120),category:z.string().max(80).optional(),quantity:z.string().max(40).optional(),size:z.string().max(80).optional(),brand:z.string().trim().max(120).optional(),barcode:z.string().regex(/^\d{8,14}$/).optional(),goal:z.enum(['Lower fat','Lower sugar','Lower calorie','Higher protein','Lactose-free','Plant-based','Lower price']).optional()}).parse(p.input);
  return recommendShoppingAlternatives(userId,input);
 }
 if(p.operation==='create'){
  const {items,logoRef,...data}=listInput.parse(p.input);
  const id=idempotencyKey ? createHash('sha256').update(userId+':'+idempotencyKey).digest('hex') : randomUUID();
  const photos=await referencedPhotos(prisma,userId,items);
  const storeLogoData=await referencedLogo(prisma,userId,{...data,logoRef})??data.storeLogoData;
  await prisma.shoppingList.upsert({where:{id},update:{},select:{id:true},create:{id,...data,storeLogoData,userId,items:{create:items.map(({imageRef,...i},sortOrder)=>({...i,imageData:i.imageData??(imageRef?photos.get(imageRef):undefined),id:randomUUID(),sortOrder}))}}});
  return {list:await savedList(prisma,id,light)};
 }
 if(!p.id)throw new MomentError('List not found.',404);
 if(p.operation==='check')return checkItem(userId,p.id,p.revision,p.input);
 return prisma.$transaction(async tx=>{
  // Only completing a weekly trip copies the photos themselves.
  const photos=p.operation==='complete';
  const list=await tx.shoppingList.findFirst({where:{id:p.id,userId},include:{items:{orderBy:{sortOrder:'asc'},omit:{imageData:!photos}}}});
  if(!list)throw new MomentError('List not found.',404);
  if(p.operation==='share'){
   await tx.shoppingList.update({where:{id:list.id},data:{shareToken:list.shareToken??randomBytes(32).toString('hex')}});return {list:await savedList(tx,list.id,light)};
  }
  if(p.operation==='revoke'){await tx.shoppingList.update({where:{id:list.id},data:{shareToken:null}});return {list:await savedList(tx,list.id,light)};}
  // Deleting expresses the owner's intent regardless of which device last edited the list.
  if(p.operation==='delete'){await tx.shoppingList.delete({where:{id:list.id}});return {ok:true};}
  // Completing a trip that is already complete (the first answer was lost on the way back, or another device
  // got there first) is answered as it was the first time, whatever revision the caller still holds. Nothing
  // is written, so a weekly trip still has exactly one next list.
  if(p.operation==='complete'&&list.completedAt){
   const next=list.weekly?await tx.shoppingList.findFirst({where:{userId,generatedFrom:list.id},orderBy:{createdAt:'asc'},select:{id:true}}):null;
   return {list:await savedList(tx,next?.id??list.id,light)};
  }
  if(p.revision!==list.revision)throw new MomentError('This list changed on another device. Refresh before saving.',409);
  const claim=await tx.shoppingList.updateMany({where:{id:list.id,userId,revision:p.revision},data:{revision:{increment:1}}});
  if(!claim.count)throw new MomentError('This list changed. Refresh and try again.',409);
  if(p.operation==='complete'){
   await tx.shoppingList.update({where:{id:list.id},data:{completedAt:new Date()}});
   if(!list.weekly){
    // A one-off list has no next trip, so its email schedule ends with it.
    const schedule=await tx.shoppingEmailSchedule.findUnique({where:{listId:list.id}});
    if(schedule){
     await tx.shoppingEmailSchedule.update({where:{id:schedule.id},data:{enabled:false}});
     await tx.shoppingEmailRun.updateMany({where:{scheduleId:schedule.id,status:'pending'},data:{status:'cancelled',detail:'Shopping trip completed'}});
    }
    return {list:await savedList(tx,list.id,light)};
   }
   const today=new Intl.DateTimeFormat('en-CA',{timeZone:list.timeZone,year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
   const nextList=await tx.shoppingList.create({data:{userId,title:list.title,storeLogoData:list.storeLogoData,storeName:list.storeName,storeAddress:list.storeAddress,storeZip:list.storeZip,storePlaceId:list.storePlaceId,storeWebsite:list.storeWebsite,date:nextShoppingDate(list.date,today),timeZone:list.timeZone,weekly:true,generatedFrom:list.id,items:{create:list.items.map((i,sortOrder)=>({id:randomUUID(),name:i.name,category:i.category,quantity:i.quantity,size:i.size,notes:i.notes,imageData:i.imageData,brand:i.brand,barcode:i.barcode,favorite:i.favorite,favoriteAlternatives:i.favoriteAlternatives??undefined,checked:false,sortOrder}))}},select:{id:true}});
   await tx.shoppingEmailSchedule.updateMany({where:{listId:list.id},data:{updatedAt:new Date()}});
   const schedule=await tx.shoppingEmailSchedule.findUnique({where:{listId:list.id}});
   if(schedule?.sendDate){
    await tx.shoppingEmailSchedule.update({where:{id:schedule.id},data:{enabled:false}});
    await tx.shoppingEmailRun.updateMany({where:{scheduleId:schedule.id,status:'pending'},data:{status:'cancelled',detail:'Shopping trip completed'}});
   }else if(schedule){
    // A trip finished before its email went out skips that week instead of emailing next week's list early.
    const attached=new Date(Math.max(list.createdAt.getTime(),schedule.createdAt.getTime()));
    const skip=schedule.enabled&&!await tx.shoppingEmailRun.count({where:{scheduleId:schedule.id,dueAt:{gte:attached}}});
    if(skip)await tx.shoppingEmailRun.create({data:{scheduleId:schedule.id,dueAt:schedule.nextRunAt,retryAt:schedule.nextRunAt,status:'skipped',recipient:schedule.recipient,subject:'Shopping list',body:'',detail:'Shopping trip completed before the scheduled email'}});
    await tx.shoppingEmailSchedule.update({where:{id:schedule.id},data:{listId:nextList.id,...(skip?{nextRunAt:nextWeekly(new Date(Math.max(Date.now(),schedule.nextRunAt.getTime())),schedule)}:{})}});
   }
   return {list:await savedList(tx,nextList.id,light)};
  }
  if(list.completedAt)throw new MomentError('Copy this completed list to make changes.');
  const {items,logoRef,...data}=listInput.parse(p.input);
  data.storeLogoData=await referencedLogo(tx,userId,{...data,logoRef})??data.storeLogoData;
  // Do not retain a previous store's identity when an older client changes location. A field the client
  // did not send is not a change: a client that knows nothing of stores must not strip the store's website
  // and place from a list just by saving it.
  const moved=(sent:string|null|undefined,stored:string|null)=>sent!==undefined&&sent!==stored;
  if (moved(data.storeName,list.storeName) || moved(data.storeAddress,list.storeAddress) || moved(data.storeZip,list.storeZip)) {
    data.storeWebsite ??= null; data.storePlaceId ??= null;
  }
  if (data.storeName !== undefined && data.storeName !== list.storeName && data.storeLogoData === undefined) data.storeLogoData = null;
  await tx.shoppingList.update({where:{id:list.id},data,select:{id:true}});
  const sameStore=(data.storeName===undefined||data.storeName===list.storeName)&&(data.storeZip===undefined||data.storeZip===list.storeZip);
  await saveItems(tx,userId,list.id,list.items,items,sameStore);
  return {list:await savedList(tx,list.id,light)};
 });
}

type StoredItem=Omit<Prisma.ShoppingItemGetPayload<object>,'imageData'>&{imageData?:string|null};
/** Brings a list's items to what was sent, writing only the rows that differ. */
async function saveItems(tx:Db,userId:string,listId:string,stored:StoredItem[],items:ItemInput[],sameStore:boolean){
 const before=new Map(stored.map(i=>[i.id,i]));
 const kept=new Set(items.map(i=>i.id));
 const removed=stored.filter(i=>!kept.has(i.id)).map(i=>i.id);
 // Read first: a new row may take its photo from one this save removes.
 const photos=await referencedPhotos(tx,userId,items);
 // Older clients send every photo back with every save; compare so an unchanged one is not rewritten.
 const sent=items.filter(i=>i.imageData&&before.has(i.id)).map(i=>i.id);
 const current=new Map(sent.length?(await tx.shoppingItem.findMany({where:{listId,id:{in:sent}},select:{id:true,imageData:true}})).map(i=>[i.id,i.imageData]):[]);
 if(removed.length)await tx.shoppingItem.deleteMany({where:{listId,id:{in:removed}}});
 const added:Prisma.ShoppingItemCreateManyInput[]=[];
 const ticks={true:[] as string[],false:[] as string[]};
 // Removing or adding items leaves the others in place, so renumber only when the order itself changed.
 const positions=items.map(i=>before.get(i.id)?.sortOrder);
 const last=Math.max(-1,...stored.map(i=>i.sortOrder));
 let place=-1;
 const inOrder=positions.every(at=>{const next=at??Math.max(place,last)+1;const ok=next>place;place=next;return ok;});
 let end=last;
 for(const [index,{imageRef,imageData:photo,id,...item}] of items.entries()){
  const sortOrder=inOrder?positions[index]??++end:index;
  const old=before.get(id);
  const imageData=photo!==undefined?photo:imageRef&&imageRef!==id?photos.get(imageRef)??undefined:undefined;
  // Preserve IDs already owned by this list; never accept IDs from another list.
  if(!old){added.push({...item,favoriteAlternatives:item.favoriteAlternatives,imageData:imageData??(imageRef?photos.get(imageRef):null)??null,id:randomUUID(),listId,sortOrder});continue;}
  const next={name:item.name,category:item.category,quantity:item.quantity,size:item.size,notes:item.notes,checked:item.checked,brand:item.brand??null,barcode:item.barcode??null,favorite:item.favorite??null,sortOrder};
  const data:Prisma.ShoppingItemUpdateInput={};
  const changed=(Object.keys(next) as Array<keyof typeof next>).filter(k=>next[k]!==old[k]);
  for(const k of changed)Object.assign(data,{[k]:next[k]});
  if(JSON.stringify(item.favoriteAlternatives??null)!==JSON.stringify(old.favoriteAlternatives??null))data.favoriteAlternatives=item.favoriteAlternatives??Prisma.DbNull;
  // An offer belongs to the exact product and store it was chosen for.
  const sameProduct=old.name===item.name&&old.size===item.size&&old.notes===item.notes&&(old.brand??undefined)===item.brand;
  if(old.chosenOffer!==null&&!(sameProduct&&sameStore))data.chosenOffer=Prisma.DbNull;
  if(imageData!==undefined&&!(photo&&current.get(id)===photo))data.imageData=imageData;
  if(Object.keys(data).join()==='checked')ticks[`${item.checked}`].push(id);
  else if(Object.keys(data).length)await tx.shoppingItem.update({where:{id},data,select:{id:true}});
 }
 for(const checked of [true,false])if(ticks[`${checked}`].length)await tx.shoppingItem.updateMany({where:{listId,id:{in:ticks[`${checked}`]}},data:{checked}});
 if(added.length)await tx.shoppingItem.createMany({data:added});
}
/** Ticks one item. Answers with the new revision, which the client's copy of the list needs for its next write. */
async function checkItem(userId:string,id:string,revision:number|undefined,raw:unknown){
 const {itemId,checked}=z.object({itemId:z.string().max(100),checked:z.boolean()}).parse(raw);
 return prisma.$transaction(async tx=>{
  const list=await tx.shoppingList.findFirst({where:{id,userId},select:{revision:true,completedAt:true}});
  if(!list)throw new MomentError('List not found.',404);
  if(list.completedAt)throw new MomentError('Copy this completed list to make changes.');
  if(revision!==list.revision)throw new MomentError('This list changed on another device. Refresh before saving.',409);
  const claim=await tx.shoppingList.updateMany({where:{id,userId,revision,completedAt:null},data:{revision:{increment:1}}});
  if(!claim.count)throw new MomentError('This list changed. Refresh and try again.',409);
  if(!(await tx.shoppingItem.updateMany({where:{id:itemId,listId:id},data:{checked}})).count)throw new MomentError('This item is no longer in your list.',404);
  return {ok:true,revision:revision+1};
 });
}
