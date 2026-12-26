import { bloombergLive } from '@/server/bloomberg-live';
import { createNonce } from '@/lib/csp';

// One account-independent document. Native WebViews use their app ID as the base URL.
export async function GET() {
  const id = await bloombergLive();
  const nonce = createNonce();
  const policy = "default-src 'none'; script-src 'nonce-" + nonce +
    "' https://www.youtube.com; frame-src https://www.youtube.com; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="referrer" content="strict-origin-when-cross-origin">
<title>Bloomberg Television on YouTube</title>
<style>
html,body,#player,iframe{margin:0;width:100%;height:100%;border:0;background:#090912;color:white}
body{display:grid;place-items:center;font:16px system-ui;text-align:center}
p{padding:16px;line-height:1.5}
</style></head>
<body>
<p role="status" id="status">${id ? 'Loading Bloomberg Television…' : 'Bloomberg Live is unavailable here. Try YouTube.'}</p>
${id ? `<script nonce="${nonce}">
const statusText = document.getElementById('status');
let failed = false;
let progress;
function playback(event) {
  clearInterval(progress);
  if (event.data === YT.PlayerState.ENDED) return unavailable();
  if (event.data !== YT.PlayerState.PLAYING) {
    document.title = 'Bloomberg Television on YouTube';
    return;
  }
  // Announce playback only after the official player clock advances.
  const start = event.target.getCurrentTime();
  progress = setInterval(() => {
    if (event.target.getCurrentTime() >= start + 2) {
      clearInterval(progress);
      document.title = 'Bloomberg Live playing';
    }
  }, 1000);
}
function unavailable() {
  failed = true;
  clearInterval(progress);
  document.title = 'Bloomberg Live unavailable';
  clearTimeout(timer);
  document.getElementById('player')?.remove();
  statusText.hidden = false;
  statusText.textContent = 'Live playback unavailable. Try YouTube.';
}
const timer = setTimeout(unavailable, 15000);
window.onYouTubeIframeAPIReady = function () {
  if (failed) return;
  const host = document.createElement('div');
  host.id = 'player';
  document.body.appendChild(host);
  statusText.hidden = true;
  new YT.Player(host, {
    videoId: '${id}', width: '100%', height: '100%',
    playerVars: { origin: new URL(document.baseURI).origin, autoplay: 0, controls: 1, playsinline: 1, fs: 1 },
    events: {
      onReady: () => clearTimeout(timer),
      onError: unavailable,
      onStateChange: playback
    }
  });
};
</script>
<script nonce="${nonce}" src="https://www.youtube.com/iframe_api" async></script>` : ''}
</body></html>`;
  return new Response(html, { headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': policy + "; frame-ancestors 'self'",
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Cache-Control': 'no-store',
  } });
}
