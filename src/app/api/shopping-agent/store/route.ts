import { ExecuteError } from '@/server/execute-email/provider';
import { reply } from '@/server/shopping-agent/domain';
import { storeReply } from '@/server/shopping-agent/service';

// Serve a standalone form with no application scripts, analytics, cookies or referrer.
// The browser fragment is never included in HTTP access logs or link-preview requests.
export function GET() {
  const script = `const token=location.hash.slice(1); history.replaceState(null,'',location.pathname);
 const form=document.querySelector('form'), result=document.querySelector('output');
 form.onsubmit=async e=>{e.preventDefault(); const action=e.submitter.value;
 if(action==='confirm'&&!form.pickup.value){result.textContent='Choose a pickup time.';return;}
 const pickupAt=form.pickup.value?new Date(form.pickup.value).toISOString():undefined;
 try{const res=await fetch(location.pathname,{method:'POST',credentials:'omit',headers:{'Content-Type':'application/json'},body:JSON.stringify({token,action,pickupAt})});
 result.textContent=res.ok?'Response recorded.':(await res.json()).error;}catch{result.textContent='Connection failed. Try again.';}};`;
  const nonce = crypto.randomUUID();
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="light dark"><title>Store pickup confirmation</title><main><h1>Store pickup confirmation</h1><form><label>Pickup time in your local time zone <input type="datetime-local" name="pickup"></label><button value="confirm">Confirm pickup time</button><button value="ready">Groceries are ready now</button></form><output aria-live="polite"></output></main><script nonce="${nonce}">${script}</script></html>`,
    {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
        'X-Robots-Tag': 'noindex',
        'Content-Security-Policy':
          "default-src 'none'; script-src 'nonce-" +
          nonce +
          "'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
      },
    },
  );
}
export async function POST(req: Request) {
  const headers = { 'Cache-Control': 'no-store' };
  try {
    if (!req.headers.get('content-type')?.startsWith('application/json'))
      throw new ExecuteError('JSON required.', 415);
    const raw = await req.text();
    if (raw.length > 1024) throw new ExecuteError('Request too large.', 413);
    const input = reply.safeParse(JSON.parse(raw));
    if (!input.success) throw new ExecuteError('Check the link and pickup time.');
    return Response.json(await storeReply(input.data), { headers });
  } catch (e) {
    return Response.json(
      { error: e instanceof ExecuteError ? e.message : 'Could not record the response.' },
      { status: e instanceof ExecuteError ? e.status : 400, headers },
    );
  }
}
