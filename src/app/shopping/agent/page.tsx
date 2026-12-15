import { notFound, redirect } from 'next/navigation';
import { Authed } from '@/components/authed';
import { ShoppingAgent } from '@/components/shopping-agent';
import { currentUser } from '@/server/auth';
import { ExecuteError } from '@/server/execute-email/provider';
import { snapshot } from '@/server/shopping-agent/service';

export default async function Page({ searchParams }: { searchParams: Promise<{ list?: string }> }) {
  if (process.env.NEXDO_SHOPPING_AGENT_ENABLED !== 'true') notFound();
  const { list } = await searchParams;
  if (list && !/^[a-f0-9]{64}$/.test(list)) notFound();
  const user = await currentUser();
  if (!user) redirect('/login?shoppingAgent=1' + (list ? '&list=' + list : ''));
  let status = null;
  try {
    if (list) status = await snapshot(user.id, list);
  } catch (e) {
    if (e instanceof ExecuteError && e.status === 404) notFound();
    throw e;
  }
  return (
    <Authed>
      <ShoppingAgent key={list || 'new'} initial={status} initialZone={user.timeZone} />
    </Authed>
  );
}
