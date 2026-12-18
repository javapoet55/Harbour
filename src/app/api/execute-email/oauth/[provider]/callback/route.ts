import { NextRequest } from 'next/server';
import { requireUser } from '@/server/auth';
import { confirmConnect, finishConnect, providers, webFlow, type MailProvider } from '@/server/execute-email/provider';

export async function GET(req: NextRequest, ctx: { params: Promise<{ provider: string }> }) {
  let location = 'nexdo://execute-email?status=error';
  try {
    const provider = (await ctx.params).provider as MailProvider;
    const params = new URL(req.url).searchParams;
    const code = params.get('code'), state = params.get('state');
    if (providers.includes(provider) && state) {
      const web = webFlow(provider, state);
      if (web) {
        const back = new URLSearchParams({ connection: 'error' });
        if (web.task) back.set('task', web.task);
        if (web.list) back.set('list', web.list);
        location = '/execution-center/email?' + back;
        if (code && !params.has('error') && req.cookies.get('execute_web_' + provider)?.value === web.nonce) {
          const user = await requireUser();
          if (user.id === web.userId) {
            await confirmConnect(user.id, await finishConnect(provider, code, state));
            back.set('connection', 'connected');
            location = '/execution-center/email?' + back;
          }
        }
      } else if (code && !params.has('error')) {
        const ticket = await finishConnect(provider, code, state);
        location = 'nexdo://execute-email?status=confirm&ticket=' + encodeURIComponent(ticket);
      }
    }
  } catch { /* Never expose provider responses, credentials or codes. */ }
  return new Response(null, { status: 303, headers: {
    Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
  } });
}
