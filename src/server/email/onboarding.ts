import { APP_STORE_URL, ONBOARDING_ORIGIN } from '@/server/onboarding-policy';
import { EMAIL_LOGO_PATH, emailSupportAddress, escapeHtml, fontStack, type RenderedEmail } from './template';

export const ONBOARDING_SUBJECT = 'Welcome to NexDo! Let’s make your day easier ✨';
const preheader = 'Plan by voice, shop together, and listen on the go.';
const voice = 'Plan your day by voice';
const example = '“Schedule lunch with Maya on Friday at noon.”';
const features = [
  { image: 'shopping', title: 'Shop together', description: 'Share a grocery list with family or friends.' },
  { image: 'listen', title: 'Listen on the go', description: 'Hear the latest stories on topics you love.' },
];
const review = 'Review NexDo on the App Store';
const why = 'You’re receiving this because you joined NexDo.';
const optOut = 'Unsubscribe from product emails';
const art = ONBOARDING_ORIGIN + '/email/signup-followup/';
const font = 'font-family:' + fontStack + ';';
const table = '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0"';
const link = 'color:#4435ce;text-decoration:underline;';

function featureRows() {
  return features.map(({ image, title, description }, index) => {
    const border = index ? 'border-top:1px solid #dadceb;' : '';
    return `<tr>
      <td width="27%" valign="middle" style="${border}padding:14px 0">
        <img src="${art}${image}.jpg" alt="" width="145" style="display:block;width:100%;max-width:145px;height:auto;border:0">
      </td>
      <td valign="middle" class="copy" style="${border}${font}padding:16px 0 16px 17px">
        <h2 style="margin:0 0 5px;font-size:29px;line-height:1.12;letter-spacing:-.7px;color:#0b0b32;font-weight:800">${title}</h2>
        <p style="margin:0;font-size:18px;line-height:1.4;text-wrap:pretty;color:#393951">${description}</p>
      </td>
    </tr>`;
  }).join('');
}

export function renderOnboardingEmail(name: string, address: string, token: string): RenderedEmail {
  const first = name.trim().split(/\s+/)[0].slice(0, 80);
  const greeting = first ? `Welcome, ${first}!` : 'Welcome!';
  const support = emailSupportAddress() || 'support@nexdoapp.com';
  const unsubscribe = ONBOARDING_ORIGIN + '/api/onboarding/unsubscribe?token=' + encodeURIComponent(token);
  const text = [
    greeting,
    voice + '\n' + example,
    ...features.map(({ title, description }) => title + '\n' + description),
    'Open NexDo: ' + ONBOARDING_ORIGIN,
    review + ': ' + APP_STORE_URL,
    why + '\n' + address,
    'Contact support: ' + support + '\n' + optOut + ': ' + unsubscribe,
  ].join('\n\n');

  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting">
<title>${ONBOARDING_SUBJECT}</title>
<style>
@media only screen and (max-width:520px) {
  .panel { padding:0 8px!important }
  .header { padding:16px 8px!important }
  .greeting { font-size:19px!important }
  .inset { padding:0 8px!important }
  .copy { padding:14px 0 14px 12px!important }
  .copy h2 { font-size:21px!important;letter-spacing:-.4px!important }
  .copy p { font-size:15px!important }
  .open { font-size:20px!important;line-height:50px!important }
  .review { font-size:15px!important;padding:15px 0 19px!important }
  .footer { font-size:13px!important;padding:16px 12px 22px!important }
}
@media only screen and (max-width:355px) {
  .footer a { display:block!important;padding:3px 0 }
  .separator { display:none!important }
  .address { display:inline-block;max-width:240px;margin:4px 0;text-wrap:balance }
}
</style>
</head>
<body style="margin:0;padding:0;background-color:#f2f4fb;-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${preheader}</div>
${table} bgcolor="#f2f4fb"><tr><td align="center">
<!--[if mso]><table role="presentation" width="600" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
${table} style="max-width:600px;table-layout:fixed">
<tr><td class="panel" bgcolor="#ffffff" style="padding:0 14px">
  <div class="header" style="padding:20px 16px">
    ${table} style="table-layout:fixed"><tr>
      <td width="38%"><img src="${ONBOARDING_ORIGIN}${EMAIL_LOGO_PATH}" width="186" alt="NexDo" style="display:block;width:100%;max-width:186px;height:auto;border:0"></td>
      <td align="right" class="greeting" style="${font}padding-left:10px;font-size:26px;line-height:1.2;font-weight:800;letter-spacing:-.6px;color:#0b0b32;word-break:break-word;overflow-wrap:anywhere">${escapeHtml(greeting)}</td>
    </tr></table>
  </div>
  <h1 style="margin:0;${font}font-size:20px;line-height:1.35;color:#0b0b32">
    <img src="${art}voice.jpg" width="572" alt="${voice}. ${example}" style="display:block;width:100%;height:auto;border:0">
  </h1>
  <div class="inset" style="padding:0 13px">
    ${table} style="table-layout:fixed">${featureRows()}</table>
    ${table}><tr>
      <td align="center" bgcolor="#4834ee" style="border-radius:20px;background-image:linear-gradient(110deg,#126ce9,#4625ff 55%,#8522ef)">
        <a class="open" href="${ONBOARDING_ORIGIN}" style="display:block;${font}font-size:26px;font-weight:800;line-height:60px;text-decoration:none;color:#ffffff">Open NexDo &nbsp;→</a>
      </td>
    </tr></table>
    <p align="center" class="review" style="margin:0;padding:18px 0 22px;${font}font-size:17px;line-height:1.4;color:#4435ce">☆&nbsp; <a href="${APP_STORE_URL}" style="${link}">${review}</a></p>
  </div>
</td></tr>
<tr><td class="footer" align="center" style="${font}font-size:14px;line-height:1.6;color:#52566c;padding:18px 15px 25px">
  ${why}<br>
  <span class="address">${escapeHtml(address)}</span><br>
  <a href="mailto:${escapeHtml(support)}" style="color:#42465b;text-decoration:underline">Contact support</a>
  <span class="separator">&nbsp;·&nbsp;</span>
  <a href="${unsubscribe}" style="color:#42465b;text-decoration:underline">${optOut}</a>
</td></tr>
</table>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table>
</body></html>`;
  return { html, text };
}
