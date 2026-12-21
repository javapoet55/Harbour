import { retailerIdentity } from '@/server/shopping/brands/identity';
import { requireUser } from '@/server/auth';
import { prisma } from '@/server/db';
import { consumeLimit } from '@/server/signup/abuse';
import { storeBrandService } from '@/server/shopping/brands/service';
import { jsonError } from '@/lib/http';
const headers = { 'Cache-Control': 'private, no-store' };
export async function GET(req: Request) {
  try {
    const user = await requireUser();
    const params = new URL(req.url).searchParams;
    const id = params.get('listId');
    const retailer = params.get('retailer');
    if (id === null && retailer && retailer.length <= 60) {
      const store = retailerIdentity(retailer);
      if (!store.expectedDomain) return Response.json({ error: 'Unknown retailer.' }, { status: 400, headers });
      await consumeLimit('shopping-store-brand', user.id, 30, 60000);
      const { displayName, logoUrl } = await storeBrandService.resolve(store.displayName, store.expectedDomain);
      return Response.json({ brand: { displayName, logoUrl } }, { headers });
    }
    if (!id || id.length > 100) return Response.json({ error: 'Choose a shopping list.' }, { status: 400, headers });
    const list = await prisma.shoppingList.findFirst({ where: { id, userId: user.id }, select: { storeName: true, storeWebsite: true } });
    if (!list) return Response.json({ error: 'List not found.' }, { status: 404, headers });
    await consumeLimit('shopping-store-brand', user.id, 30, 60000);
    return Response.json({ brand: await storeBrandService.resolve(list.storeName ?? '', list.storeWebsite) }, { headers });
  } catch (e) { return jsonError(e); }
}
