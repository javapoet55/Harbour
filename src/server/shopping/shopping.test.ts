import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {prisma} from '@/server/db';
import {shoppingAction,shoppingLists,shoppingListsLight,shoppingPhotos} from './service';
import {parseShopping,nextShoppingDate,listInput} from './domain';
let owner='',other='';
beforeAll(async()=>{owner=(await prisma.user.create({data:{email:randomUUID()+'@example.com',name:'Shopper',passwordHash:''}})).id;other=(await prisma.user.create({data:{email:randomUUID()+'@example.com',name:'Other',passwordHash:''}})).id});
afterAll(async()=>{await prisma.user.deleteMany({where:{id:{in:[owner,other]}}})});
const input=()=>({title:'Weekly Shopping',date:'2030-09-21',timeZone:'America/Los_Angeles',weekly:true,items:[{id:randomUUID(),name:'Milk',category:'Dairy & Eggs',quantity:'2',size:'1 gallon',notes:'Organic',checked:true}]});
describe('shopping lists',()=>{
 it('parses continuous dictation into editable quantities and sizes',()=>{
  const result=parseShopping('Add six bananas, one gallon of milk; eggs and four organic tomatoes.');
  expect(result.map(i=>[i.name,i.quantity,i.size])).toEqual([['bananas','6',''],['milk','1','gallon'],['eggs','1',''],['organic tomatoes','4','']]);
  expect(result.map(i=>i.category)).toEqual(['Produce','Dairy & Eggs','Dairy & Eggs','Produce']);
  expect(parseShopping('one and a half pounds of chicken')[0]).toMatchObject({quantity:'1.5',size:'pounds',name:'chicken'});
  expect(parseShopping('ice cream')[0].category).toBe('Frozen');
  expect(parseShopping('mac and cheese')).toHaveLength(1);
  expect(parseShopping('two bags of rice 5 kg')[0]).toMatchObject({quantity:'2',size:'bags · 5 kg',name:'rice'});
 });
 it('preserves local weekly dates across month/year and skipped weeks',()=>{
  expect(nextShoppingDate('2026-12-26','2026-12-26')).toBe('2027-01-02');
  expect(nextShoppingDate('2026-09-05','2026-09-22')).toBe('2026-09-26');
  expect(listInput.safeParse({...input(),date:'2030-02-30'}).success).toBe(false);
 });
 it('persists item details, rejects stale edits and prevents cross-account access',async()=>{
  const created=await shoppingAction(owner,{operation:'create',input:input()});
  if(!('list' in created)||!created.list)throw Error('Missing list');
  const list=created.list;
  expect(list.items[0]).toMatchObject({quantity:'2',size:'1 gallon',notes:'Organic'});
  await expect(shoppingAction(other,{operation:'save',id:list.id,revision:0,input:input()})).rejects.toThrow('not found');
  await shoppingAction(owner,{operation:'save',id:list.id,revision:0,input:{...input(),title:'Costco'}});
  await expect(shoppingAction(owner,{operation:'save',id:list.id,revision:0,input:input()})).rejects.toThrow('changed');
  expect((await shoppingLists(other))).toHaveLength(0);
 });
 it('completes a trip once and copies groceries unchecked into next week',async()=>{
  const created=await shoppingAction(owner,{operation:'create',input:input()});if(!('list'in created)||!created.list)throw Error();
  const result=await shoppingAction(owner,{operation:'complete',id:created.list.id,revision:0});if(!('list'in result)||!result.list)throw Error();
  expect(result.list.date).toBe('2030-09-28');expect(result.list.items[0].checked).toBe(false);
  expect(result.list.items[0].size).toBe('1 gallon');
  expect((await prisma.shoppingList.findUniqueOrThrow({where:{id:created.list.id}})).completedAt).not.toBeNull();
  // A repeat (the answer was lost, or a second device) gets the same next list and writes nothing.
  const completedAt=(await prisma.shoppingList.findUniqueOrThrow({where:{id:created.list.id}})).completedAt;
  for(const revision of [0,1,7]){
   const again=await shoppingAction(owner,{operation:'complete',id:created.list.id,revision});if(!('list'in again)||!again.list)throw Error();
   expect(again.list.id).toBe(result.list.id);
  }
  expect(await prisma.shoppingList.count({where:{generatedFrom:created.list.id}})).toBe(1);
  expect(await prisma.shoppingList.findUniqueOrThrow({where:{id:created.list.id}})).toMatchObject({completedAt,revision:1});
  // Once next week's list is deleted, the repeat answers with the completed trip itself.
  await shoppingAction(owner,{operation:'delete',id:result.list.id});
  const alone=await shoppingAction(owner,{operation:'complete',id:created.list.id,revision:0});if(!('list'in alone)||!alone.list)throw Error();
  expect(alone.list).toMatchObject({id:created.list.id});expect(alone.list.completedAt).not.toBeNull();
  await expect(shoppingAction(other,{operation:'complete',id:created.list.id,revision:1})).rejects.toThrow('not found');
 });
 it('answers a repeated completion of a one-off list with that list, and still refuses a stale one that is open',async()=>{
  const created=await shoppingAction(owner,{operation:'create',input:{...input(),weekly:false}});if(!('list'in created)||!created.list)throw Error();
  await expect(shoppingAction(owner,{operation:'complete',id:created.list.id,revision:5})).rejects.toMatchObject({status:409});
  const done=await shoppingAction(owner,{operation:'complete',id:created.list.id,revision:0});if(!('list'in done)||!done.list)throw Error();
  const again=await shoppingAction(owner,{operation:'complete',id:created.list.id,revision:0});if(!('list'in again)||!again.list)throw Error();
  expect(again.list.id).toBe(created.list.id);expect(again.list.completedAt).toEqual(done.list.completedAt);
  expect(await prisma.shoppingList.count({where:{generatedFrom:created.list.id}})).toBe(0);
 });
 it('only shares explicitly, revokes access and deletes owned items',async()=>{
  const created=await shoppingAction(owner,{operation:'create',input:input()});if(!('list'in created)||!created.list)throw Error();
  const list=created.list;expect(list.shareToken).toBeNull();
  const shared=await shoppingAction(owner,{operation:'share',id:list.id});if(!('list'in shared)||!shared.list)throw Error();
  expect(shared.list.shareToken).toMatch(/^[a-f0-9]{64}$/);
  await expect(shoppingAction(other,{operation:'share',id:list.id})).rejects.toThrow('not found');
  await shoppingAction(owner,{operation:'revoke',id:list.id});
  expect(await prisma.shoppingList.findUnique({where:{shareToken:shared.list.shareToken!}})).toBeNull();
  await shoppingAction(owner,{operation:'delete',id:list.id,revision:0});
  expect(await prisma.shoppingItem.count({where:{listId:list.id}})).toBe(0);
 });
 it('keeps attached images through save and weekly copy, and removes them explicitly',async()=>{
  const data={...input(),items:[{...input().items[0],imageData:'/9j/AA=='}]};
  const created=await shoppingAction(owner,{operation:'create',input:data});if(!('list'in created)||!created.list)throw Error();
  expect(created.list.items[0].imageData).toBe('/9j/AA==');
  const copied=await shoppingAction(owner,{operation:'complete',id:created.list.id,revision:0});if(!('list'in copied)||!copied.list)throw Error();
  expect(copied.list.items[0].imageData).toBe('/9j/AA==');
  const saved=await shoppingAction(owner,{operation:'save',id:copied.list.id,revision:0,input:{...data,items:[{...data.items[0],imageData:null}]}});
  if(!('list'in saved)||!saved.list)throw Error();expect(saved.list.items[0].imageData).toBeNull();
  expect(listInput.safeParse({...data,items:[{...data.items[0],imageData:'<svg onload=bad>'}]}).success).toBe(false);
 });

});

it('parses common metric sizes and spoken half measures without corrupting item names',()=>{
 expect(parseShopping('500 g rice, 250 ml milk, half a gallon of milk').map(i=>[i.name,i.quantity,i.size])).toEqual([
  ['rice','500','g'],['milk','250','ml'],['milk','0.5','gallon']
 ]);
});
it('returns the original list on create retries and scopes keys to the owner',async()=>{
 const key=randomUUID();const a=await shoppingAction(owner,{operation:'create',input:input()},key);
 const b=await shoppingAction(owner,{operation:'create',input:input()},key);
 const c=await shoppingAction(other,{operation:'create',input:input()},key);
 if(!('list'in a)||!a.list||!('list'in b)||!b.list||!('list'in c)||!c.list)throw Error();
 expect(a.list.id).toBe(b.list.id);expect(a.list.id).not.toBe(c.list.id);
});
it('keeps a shared link on the explicitly shared trip after weekly completion',async()=>{
 const a=await shoppingAction(owner,{operation:'create',input:input()});if(!('list'in a)||!a.list)throw Error();
 const shared=await shoppingAction(owner,{operation:'share',id:a.list.id});if(!('list'in shared)||!shared.list)throw Error();
 const next=await shoppingAction(owner,{operation:'complete',id:a.list.id,revision:0});if(!('list'in next)||!next.list)throw Error();
 expect(next.list.shareToken).toBeNull();
 expect((await prisma.shoppingList.findUniqueOrThrow({where:{shareToken:shared.list.shareToken!}})).id).toBe(a.list.id);
});
it('persists Places identity, copies it weekly, and clears it on legacy-client store changes',async()=>{
 const data={...input(),storeName:'Costco',storeAddress:'Test address',storeZip:'94526',storePlaceId:'test-place',storeWebsite:'https://www.costco.com/warehouse'};
 const created=await shoppingAction(owner,{operation:'create',input:data});if(!('list'in created)||!created.list)throw Error('Missing list');
 expect(created.list).toMatchObject({storePlaceId:'test-place',storeWebsite:data.storeWebsite});
 const next=await shoppingAction(owner,{operation:'complete',id:created.list.id,revision:0});if(!('list'in next)||!next.list)throw Error('Missing next list');
 expect(next.list).toMatchObject({storePlaceId:'test-place',storeWebsite:data.storeWebsite});
 const legacy={...input(),storeName:'Other store',storeAddress:'New address',storeZip:'94582'};
 const saved=await shoppingAction(owner,{operation:'save',id:next.list.id,revision:0,input:legacy});if(!('list'in saved)||!saved.list)throw Error('Missing saved list');
 expect(saved.list).toMatchObject({storePlaceId:null,storeWebsite:null});
});
it('keeps the store’s website and place when a client that sends no store fields saves the list',async()=>{
 const data={...input(),storeName:'Costco',storeAddress:'Test address',storeZip:'94526',storePlaceId:'test-place',storeWebsite:'https://www.costco.com/warehouse'};
 const created=await shoppingAction(owner,{operation:'create',input:data});if(!('list'in created)||!created.list)throw Error('Missing list');
 const saved=await shoppingAction(owner,{operation:'save',id:created.list.id,revision:0,input:{...input(),title:'Renamed'}});if(!('list'in saved)||!saved.list)throw Error('Missing saved list');
 expect(saved.list).toMatchObject({title:'Renamed',storeName:'Costco',storeAddress:'Test address',storeZip:'94526',storePlaceId:'test-place',storeWebsite:data.storeWebsite});
 // Clearing the store on purpose (an empty name) still drops its identity.
 const cleared=await shoppingAction(owner,{operation:'save',id:created.list.id,revision:1,input:{...input(),storeName:''}});if(!('list'in cleared)||!cleared.list)throw Error('Missing cleared list');
 expect(cleared.list).toMatchObject({storeName:'',storePlaceId:null,storeWebsite:null});
});

function logoList(result: Awaited<ReturnType<typeof shoppingAction>>) {
 if (!('list' in result) || !result.list) throw new Error('Expected a saved shopping list');
 return result.list;
}

it('keeps custom logos per list, preserves them for older clients and clears them explicitly',async()=>{
 const logo='/9j/AA==';
 const first=logoList(await shoppingAction(owner,{operation:'create',input:{...input(),storeName:'Safeway',storeLogoData:logo}}));
 const second=logoList(await shoppingAction(owner,{operation:'create',input:{...input(),storeName:'Safeway'}}));
 expect(second.storeLogoData).toBeNull();
 const saved=logoList(await shoppingAction(owner,{operation:'save',id:first.id,revision:first.revision,input:{...input(),storeName:'Safeway'}}));
 expect(saved.storeLogoData).toBe(logo);
 await expect(shoppingAction(other,{operation:'save',id:first.id,revision:saved.revision,input:{...input(),storeLogoData:''}})).rejects.toThrow();
 const cleared=logoList(await shoppingAction(owner,{operation:'save',id:first.id,revision:saved.revision,input:{...input(),storeName:'Safeway',storeLogoData:''}}));
 expect(cleared.storeLogoData).toBeNull();
});

it('copies the logo to the next weekly trip and rejects URLs or oversized image data',async()=>{
 const logo='/9j/AA==';
 const list=logoList(await shoppingAction(owner,{operation:'create',input:{...input(),storeLogoData:logo}}));
 const next=logoList(await shoppingAction(owner,{operation:'complete',id:list.id,revision:list.revision}));
 expect(next.storeLogoData).toBe(logo);
 expect(listInput.safeParse({...input(),storeLogoData:'https://example.com/logo.png'}).success).toBe(false);
 expect(listInput.safeParse({...input(),storeLogoData:'/9j/'+'A'.repeat(90000)}).success).toBe(false);
});

const photo='/9j/AA==',other_photo='/9j/BB==',logo='/9j/CC==';
const named=(name:string,extra:object={})=>({id:randomUUID(),name,category:'Pantry',quantity:'1',size:'',notes:'',checked:false,...extra});
type Light={logoRef?:string;items:Array<{imageRef?:string;imageData?:string}>};

it('lists without photos name them, and still gives other clients the photos',async()=>{
 const list=logoList(await shoppingAction(owner,{operation:'create',input:{...input(),title:'Light',storeLogoData:logo,items:[named('Rice',{imageData:photo}),named('Salt')]}}));
 const light=(await shoppingListsLight(owner)).find(l=>l.id===list.id)! as unknown as Light;
 expect(light).toMatchObject({logoRef:list.id});expect(light).not.toHaveProperty('storeLogoData');
 expect(light.items[0].imageRef).toBe(list.items[0].id);expect(light.items[0]).not.toHaveProperty('imageData');
 expect(light.items[1]).not.toHaveProperty('imageRef');
 expect((await shoppingLists(owner)).find(l=>l.id===list.id)).toMatchObject({storeLogoData:logo,items:[{imageData:photo},{imageData:null}]});
 const phone=(await shoppingListsLight(owner,'logos')).find(l=>l.id===list.id)!;
 expect(phone).toMatchObject({storeLogoData:logo,items:[{imageRef:list.items[0].id},{}]});expect(phone).not.toHaveProperty('logoRef');expect(phone.items[0]).not.toHaveProperty('imageData');
 expect(await shoppingPhotos(owner,list.id)).toEqual({storeLogoData:logo,items:[{id:list.items[0].id,imageData:photo}]});
 expect(await shoppingPhotos(owner,list.id,true)).toEqual({storeLogoData:logo});
 await expect(shoppingPhotos(other,list.id)).rejects.toThrow('not found');
});
it('keeps, copies, replaces and removes photos sent by reference, never another person’s',async()=>{
 const list=logoList(await shoppingAction(owner,{operation:'create',input:{...input(),storeLogoData:logo,items:[named('Rice',{imageData:photo}),named('Beans',{imageData:photo}),named('Oats',{imageData:photo})]}}));
 const [rice,beans,oats]=list.items;
 const ref=(i:{id:string;name:string})=>({...named(i.name),id:i.id,imageRef:i.id});
 const saved=logoList(await shoppingAction(owner,{operation:'save',light:true,id:list.id,revision:0,input:{...input(),logoRef:list.id,items:[ref(rice),{...named('Beans'),id:beans.id,imageData:other_photo},{...named('Oats'),id:oats.id,imageData:null}]}}));
 expect(saved).not.toHaveProperty('storeLogoData');
 const stored=await prisma.shoppingList.findUniqueOrThrow({where:{id:list.id},include:{items:{orderBy:{sortOrder:'asc'}}}});
 expect(stored.storeLogoData).toBe(logo);expect(stored.items.map(i=>i.imageData)).toEqual([photo,other_photo,null]);
 const copy={...input(),logoRef:list.id,items:[{...ref(rice),id:randomUUID()}]};
 expect(logoList(await shoppingAction(owner,{operation:'create',input:copy}))).toMatchObject({storeLogoData:logo,items:[{imageData:photo}]});
 expect(logoList(await shoppingAction(other,{operation:'create',input:copy}))).toMatchObject({storeLogoData:null,items:[{imageData:null}]});
 await prisma.shoppingList.deleteMany({where:{userId:other}});
});
it('writes only the items a save changed, and keeps order, offers and details right',async()=>{
 const start=logoList(await shoppingAction(owner,{operation:'create',input:{...input(),storeName:'Safeway',items:['A','B','C','D'].map(n=>named(n,{brand:'X',favorite:true,favoriteAlternatives:['y']}))}}));
 const [a,b,c,d]=start.items;const send=(i:typeof a,extra:object={})=>({...named(i.name),id:i.id,brand:'X',favorite:true,favoriteAlternatives:['y'],...extra});
 await prisma.shoppingItem.updateMany({where:{listId:start.id},data:{chosenOffer:{id:'offer'}}});
 let list=logoList(await shoppingAction(owner,{operation:'save',id:start.id,revision:0,input:{...input(),storeName:'Safeway',items:[send(b),send(c,{checked:true}),send(d,{notes:'ripe',brand:undefined,favorite:undefined,favoriteAlternatives:undefined}),named('E')]}}));
 expect(list.items.map(i=>[i.name,i.checked,i.notes])).toEqual([['B',false,''],['C',true,''],['D',false,'ripe'],['E',false,'']]);
 expect(list.items.slice(0,3).map(i=>i.id)).toEqual([b.id,c.id,d.id]);
 expect(list.items.map(i=>i.chosenOffer)).toEqual([{id:'offer'},{id:'offer'},null,null]);
 expect(list.items[2]).toMatchObject({brand:null,favorite:null,favoriteAlternatives:null});
 list=logoList(await shoppingAction(owner,{operation:'save',id:start.id,revision:1,input:{...input(),storeName:'Costco',items:[named('F'),send(c),send(b)]}}));
 expect(list.items.map(i=>[i.name,i.checked,i.chosenOffer])).toEqual([['F',false,null],['C',false,null],['B',false,null]]);
});
it('ticks one item with the same ownership, conflict and completion rules as a save',async()=>{
 const list=logoList(await shoppingAction(owner,{operation:'create',input:{...input(),items:[named('Rice',{imageData:photo}),named('Salt')]}}));
 const tick=(who:string,revision:number,itemId=list.items[0].id)=>shoppingAction(who,{operation:'check',id:list.id,revision,input:{itemId,checked:true}});
 expect(await tick(owner,0)).toEqual({ok:true,revision:1});
 await expect(tick(owner,0)).rejects.toMatchObject({status:409});
 await expect(tick(other,1)).rejects.toMatchObject({status:404});
 await expect(tick(owner,1,'missing')).rejects.toMatchObject({status:404});
 expect(await prisma.shoppingList.findUnique({where:{id:list.id},include:{items:{orderBy:{sortOrder:'asc'}}}})).toMatchObject({revision:1,items:[{checked:true,imageData:photo},{checked:false}]});
 await shoppingAction(owner,{operation:'complete',id:list.id,revision:1});
 await expect(tick(owner,2)).rejects.toThrow('Copy this completed list');
});
