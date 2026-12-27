import { healthRoute } from '@/server/health/telemetry';
import { takeAiQuota } from '@/server/ai-quota';
import {z,ZodError} from 'zod';
import {requireUser} from '@/server/auth';
import {jsonError} from '@/lib/http';
import {MomentError} from '@/server/moments/domain';
import {mobileSnapshot,watchTrip,shoppingAction,shoppingLists,shoppingListsLight,shoppingPhotos} from '@/server/shopping/service';
const headers={'Cache-Control':'private, no-store'};
function failure(e:unknown){if(e instanceof ZodError || e instanceof SyntaxError)return Response.json({error:"Check the list name, date and item details."},{status:400,headers});return e instanceof MomentError?Response.json({error:e.message},{status:e.status,headers}):jsonError(e)}
// ?view=light: every list without photos. ?view=logos: the same, with store logos. ?photos=<list>: that list's photos. ?logo=<list>: its store logo.
async function healthHandlerGET(req:Request){try{
 const {id}=await requireUser();const params=new URL(req.url).searchParams;
 const photos=params.get('photos'),logo=params.get('logo'),view=params.get('view');
 if(view==='mobile')return Response.json(await mobileSnapshot(id),{headers});
 if(params.get('watch'))return Response.json(await watchTrip(id,params.get('watch')!,Number(params.get('revision')??-1)),{headers});
 if(photos||logo)return Response.json(await shoppingPhotos(id,(photos||logo)!,!photos),{headers});
 return Response.json({lists:await(view==='light'||view==='logos'?shoppingListsLight(id,view==='logos'?'logos':true):shoppingLists(id))},{headers});
}catch(e){return failure(e)}}
async function healthHandlerPOST(req:Request){try{const user=await requireUser();const body=await req.text();if(body.length>4000000)return Response.json({error:'List is too large.'},{status:413});const parsed=JSON.parse(body);const key=z.object({idempotencyKey:z.string().uuid().optional()}).parse(parsed).idempotencyKey;if(parsed?.operation==='alternatives')await takeAiQuota(user,'shopping_alternatives');return Response.json(await shoppingAction(user.id,parsed,key),{headers})}catch(e){return failure(e)}}

export const GET = healthRoute('GET /api/shopping', healthHandlerGET);

export const POST = healthRoute('POST /api/shopping', healthHandlerPOST);
