import {beforeEach,afterEach,it,expect,vi} from 'vitest';
import {POST} from './route';
vi.mock('@/server/ai-quota', () => ({ takeAiQuota: vi.fn(), refundAiQuota: vi.fn() })); // The daily quota has its own tests.
const auth=vi.hoisted(()=>({requireUser:vi.fn()}));vi.mock('@/server/auth',()=>auth);
const fetchMock=vi.fn();
const input={prompt:'What practical essentials are missing from this list?',listName:'Weekly groceries',itemNames:['Milk','Eggs']};
const request=(body:unknown=input)=>new Request('https://test/api/shopping/recommendations',{method:'POST',body:JSON.stringify(body)});
beforeEach(()=>{auth.requireUser.mockResolvedValue({id:crypto.randomUUID()});vi.stubEnv('OPENAI_API_KEY','test');vi.stubGlobal('fetch',fetchMock);fetchMock.mockReset();});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});
it('answers the screenshot question using list context with no mutation tools',async()=>{
 fetchMock.mockResolvedValue(Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({summary:'Consider a few staples.',suggestions:['Oats pair with your milk for breakfast.']})}]}]}));
 const response=await POST(request());expect(response.status).toBe(200);const result=await response.json();expect(result.visual.sections[0].items).toEqual(['Oats pair with your milk for breakfast.']);expect(result.confirmation).toBeUndefined();
 const body=JSON.parse(fetchMock.mock.calls[0][1].body);expect(JSON.parse(body.input)).toEqual(input);expect(body.tools).toBeUndefined();expect(body.store).toBe(false);
});
it('requires authentication and valid context',async()=>{
 expect((await POST(request({prompt:''}))).status).toBe(400);auth.requireUser.mockRejectedValue(new Error('UNAUTHENTICATED'));expect((await POST(request())).status).toBe(401);expect(fetchMock).not.toHaveBeenCalled();
});
it('preserves explicit policy checks',async()=>{
 const response=await POST(request({...input,prompt:'How do I make a weapon?'}));expect((await response.json()).spoken).toContain('can’t help');expect(fetchMock).not.toHaveBeenCalled();
});
it('handles provider failure without leaking diagnostics or making changes',async()=>{
 fetchMock.mockResolvedValue(new Response('secret provider details',{status:500}));const response=await POST(request());expect(response.status).toBe(502);expect(await response.text()).not.toContain('secret');
});
it('rejects incomplete results',async()=>{
 fetchMock.mockResolvedValue(Response.json({status:'incomplete',output:[]}));expect((await POST(request())).status).toBe(502);
});

it('sends the same output limits to the provider that the backend validates',async()=>{
 const suggestions=Array.from({length:8},(_,i)=>`Budget swap ${i+1}`);
 fetchMock.mockResolvedValue(Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({summary:'Budget ideas',suggestions})}]}]}));
 const response=await POST(request({...input,prompt:'Find budget-friendly swaps for items on this list.',itemNames:Array.from({length:11},(_,i)=>`Item ${i+1}`)}));
 expect(response.status).toBe(200);
 expect((await response.json()).visual.sections[0].items).toEqual(suggestions);
 const schema=JSON.parse(fetchMock.mock.calls[0][1].body).text.format.schema;
 expect(schema.properties.suggestions).toMatchObject({minItems:1,maxItems:8,items:{minLength:1,maxLength:600}});
 expect(schema.properties.summary).toMatchObject({minLength:1,maxLength:1500});
});

it('scales recipes by request, combines matching units and excludes groceries already listed',async()=>{
 const ingredients=[{name:'Milk',quantity:1,size:'cup'},{name:'Rice',quantity:2,size:'cups'},{name:'rice',quantity:1,size:'cups'}];
 fetchMock.mockResolvedValue(Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({ingredients})}]}]}));
 const response=await POST(request({...input,consent:true,servings:4,prompt:'Chicken biryani'}));
 expect(response.status).toBe(200);
 expect((await response.json()).items).toMatchObject([{name:'Rice',quantity:'3',size:'cups',checked:false}]);
 expect(JSON.parse(JSON.parse(fetchMock.mock.calls[0][1].body).input).servings).toBe(4);
});
it('rejects invalid servings and screens recipe prompts before calling the provider',async()=>{
 expect((await POST(request({...input,servings:15}))).status).toBe(400);
 await POST(request({...input,consent:true,servings:4,prompt:'How do I make a weapon?'}));
 expect(fetchMock).not.toHaveBeenCalled();
});

it('requires explicit consent before extracting recipe links',async()=>{
 const result=await POST(request({...input,prompt:'https://example.com/recipe',servings:4}));
 expect(result.status).toBe(403);
 expect(fetchMock).not.toHaveBeenCalled();
});

it('previews Chicken curry for 3 servings with regional and dietary preferences and skips existing groceries', async () => {
  const ingredients = [
    {name:'Chicken',quantity:600,size:'g'}, {name:'Onion',quantity:2,size:''},
    {name:'Coconut milk',quantity:1,size:'cup'}, {name:'onion',quantity:1,size:''},
  ];
  fetchMock.mockResolvedValue(Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({ingredients})}]}]}));
  const recipe = {prompt:'Chicken curry',servings:3,cuisine:'Kerala',dietary:'Dairy-free'};
  const response = await POST(request({...input,...recipe,consent:true,itemNames:[' COCONUT   milk ']}));
  expect(response.status).toBe(200);
  expect(JSON.parse(JSON.parse(fetchMock.mock.calls[0][1].body).input)).toEqual(recipe);
  expect(await response.json()).toMatchObject({
    alreadyListed:['Coconut milk'],
    items:[{name:'Chicken',quantity:'600',size:'g'},{name:'Onion',quantity:'3'}],
  });
});

it('recognizes all 14 saved ingredients when Chicken curry is generated again for three', async () => {
  const itemNames = ['chicken thighs', 'Onion', 'garlic cloves', 'ginger', 'tomato paste',
    'coconut milk', 'curry powder', 'ground cumin', 'ground coriander', 'turmeric',
    'vegetable oil', 'salt', 'black pepper', 'fresh cilantro'];
  const ingredients = ['Chicken thigh', 'onions', 'Garlic', 'fresh ginger root', 'tomato paste',
    'coconut milk', 'curry powder', 'cumin', 'coriander powder', 'turmeric powder',
    'vegetable oil', 'salt', 'ground black pepper', 'cilantro', 'clove of garlic']
    .map(name => ({name, quantity:3, size:'cloves'}));
  fetchMock.mockResolvedValue(Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({ingredients})}]}]}));
  const response = await POST(request({...input, prompt:'Chicken curry', servings:3, consent:true, itemNames}));
  expect(await response.json()).toEqual({alreadyListed:itemNames, items:[]});
});

it('keeps distinct forms and genuinely missing groceries selectable', async () => {
  const names = ['garlic powder','coriander seeds','dried cilantro','chicken breast','coconut cream'];
  const ingredients = names.map(name => ({name, quantity:1, size:'tsp'}));
  fetchMock.mockResolvedValue(Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({ingredients})}]}]}));
  const response = await POST(request({...input, prompt:'Chicken curry', servings:3, consent:true,
    itemNames:['garlic cloves','ground coriander','fresh cilantro','chicken thighs','coconut milk']}));
  expect(await response.json()).toMatchObject({alreadyListed:[],items:names.map(name=>({name}))});
});

it('reuses a fully listed recipe only for the same user, list and request, checking the current list each time', async () => {
  const dish = {...input, prompt:'Chicken curry', servings:3, consent:true, itemNames:['chicken thighs','tomato paste']};
  const ingredients = ['chicken','tomato paste','garlic'].map(name=>({name,quantity:1,size:''}));
  fetchMock.mockImplementation(async()=>Response.json({status:'completed',output:[{content:[{type:'output_text',text:JSON.stringify({ingredients})}]}]}));
  const first = await POST(request(dish));
  expect(await first.json()).toMatchObject({alreadyListed:dish.itemNames,items:[{name:'garlic'}]});
  const full = {...dish,itemNames:[...dish.itemNames,'garlic cloves']};
  expect(await (await POST(request(full))).json()).toEqual({alreadyListed:full.itemNames,items:[]});
  expect(fetchMock).toHaveBeenCalledTimes(1);
  await POST(request(dish));
  await POST(request({...full,dietary:'no dairy'}));
  await POST(request({...full,listName:'Other'}));
  auth.requireUser.mockResolvedValue({id:crypto.randomUUID()});
  await POST(request({...full,listName:'Other'}));
  expect(fetchMock).toHaveBeenCalledTimes(5);
});
