import type { TransactionalEmail } from './messages';
import { EMAIL_LOGO_PATH, emailAppUrl, emailSupportAddress, escapeHtml } from './template';

// The public QR image encodes this same destination, never an invitation or share token.
const download = 'https://nexdoapp.com/start';
const ios = 'https://apps.apple.com/us/app/nexdo-ai-tasks-planner/id6812225981';
const android = 'https://play.google.com/store/apps/details?id=com.pinslots.nexdo';
const font = "font-family:'Helvetica Neue',Helvetica,Arial,sans-serif;";
const tbl = '<table role="presentation" width="100%" border="0" cellpadding="0" cellspacing="0"';

function singleLine(value: string) {
  return value.replace(/[\p{Cc}\u2028-\u202e\u2066-\u2069]+/gu, ' ').trim();
}

function step(index: number, heading: string, details: string) {
  return `${tbl}><tr>
<td valign="top" width="52" class="step-n">
  <table role="presentation" cellspacing="0" cellpadding="0" border="0"><tr>
  <td align="center" width="36" height="36" bgcolor="#efeaff" style="${font}font-size:17px;line-height:36px;color:#552de5;font-weight:bold;border-radius:50%">${index}</td>
  </tr></table>
</td>
<td valign="top">
  <p style="margin:0 0 5px;${font}font-size:19px;font-weight:bold;line-height:24px;letter-spacing:-.3px;color:#101331">${heading}</p>
  <p style="margin:0;${font}font-size:16px;line-height:24px;color:#4c536b">${details}</p>
</td></tr></table>`;
}

type Invitation = { senderName: string; listName: string; role: 'edit' | 'view' };

export function shoppingInvitationEmail(input: Invitation): TransactionalEmail {
  const sender = singleLine(input.senderName) || 'A NexDo member';
  const list = singleLine(input.listName) || 'Shopping list';
  const permission = input.role === 'edit' ? 'Can edit' : 'View only';
  const subject = `${sender} shared a shopping list with you`;
  const preheader = 'Sign in to NexDo on your phone to accept the invitation in My Lists.';
  const support = emailSupportAddress() || 'support@nexdoapp.com';
  const origin = emailAppUrl();
  const base = origin + '/email/shopping-invite/';
  const img = (url: string, width: number, alt: string, css = '') =>
    `<img class="${css}" alt="${escapeHtml(alt)}" width="${width}" src="${escapeHtml(url)}" style="display:block;border:0;width:${width}px;max-width:100%;height:auto;color:#101331;${font}">`;
  const signIn = 'Sign in to NexDo on your phone';
  const address = 'Use the email address this invitation was sent to.';
  const text = [
    subject, `${list} · ${permission}`, '',
    'How to join',
    `1. ${signIn}. ${address}`,
    '2. Go to Shopping List → My Lists and tap Accept.', '',
    'Get the NexDo app',
    `App Store  ${ios}`,
    `Google Play  ${android}`,
    `Download page  ${download}`, '',
    `Need help? ${support}`,
  ].join('\n');
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"><meta name="color-scheme" content="light"><title>${escapeHtml(subject)}</title>
<style>body,table,td,p,a{-webkit-text-size-adjust:100%}table{border-spacing:0;mso-table-lspace:0;mso-table-rspace:0}img{border:0}a{text-decoration:none}
@media screen and (max-width:650px){
.outer{padding:12px 10px!important}.header{padding:26px 6px 26px 22px!important}.art{width:32%!important}.headline{font-size:27px!important;line-height:31px!important;letter-spacing:-.85px!important;margin:22px 0 16px!important}
.logo{width:115px!important}.tag{font-size:14px!important;line-height:20px!important;padding:8px 11px!important}.tag-icon{display:none!important}
.main{padding:26px 20px 20px!important}.step-n{width:44px!important}.how{font-size:23px!important;margin-bottom:19px!important}.get{padding:22px 16px!important}
.badges,.code{display:block!important;width:100%!important;text-align:center!important}.buttons{margin:auto!important}.code{padding:18px 0 0!important}.code table{margin:auto!important}.gap{height:19px!important}.below{padding:18px 6px!important}}
@media screen and (max-width:400px){.headline{font-size:25px!important;line-height:29px!important}.header{padding-left:18px!important}.main{padding:24px 16px 16px!important}.art{width:30%!important}.get{padding:20px 12px!important}.how{font-size:22px!important}.tag{border-radius:14px!important}}
</style></head>
<body style="margin:0;padding:0;background:#f4f6fb;color:#101331;${font}">
<div style="display:none;overflow:hidden;max-height:0;max-width:0;opacity:0;font-size:1px;line-height:1px;mso-hide:all">${preheader}</div>
${tbl} bgcolor="#f4f6fb"><tr><td align="center" class="outer" style="padding:26px 16px 0">
<!--[if mso]><table role="presentation" width="640" cellpadding="0" cellspacing="0"><tr><td><![endif]-->
${tbl} align="center" bgcolor="#ffffff" style="max-width:640px;border-radius:27px;overflow:hidden;box-shadow:0 5px 0 #eaeef8">
<tr><td height="5" bgcolor="#552de5" style="font-size:1px;line-height:5px;background:linear-gradient(90deg,#129eff,#562bff 54%,#f343c8)">&nbsp;</td></tr>
<tr><td class="header" bgcolor="#eeefff" style="padding:18px 14px 19px 40px;background:linear-gradient(112deg,#e3f3ff,#efefff 44%,#f4e5ff 86%,#ffe8f7)">
${tbl} style="table-layout:fixed"><tr><td valign="middle" style="word-break:break-word;overflow-wrap:anywhere;word-wrap:break-word">
${img(origin + EMAIL_LOGO_PATH, 138,'NexDo','logo')}
<h1 class="headline" style="margin:30px 0 20px;color:#101331;${font}font-weight:bold;font-size:34px;line-height:41px;letter-spacing:-1.2px">${escapeHtml(sender)} shared a<br><span style="color:#552de5">shopping list</span> with you</h1>
<table role="presentation" border="0" cellpadding="0" cellspacing="0" style="max-width:100%"><tr><td class="tag" bgcolor="#ffffff" style="padding:10px 17px;border-radius:22px;${font}font-size:16px;line-height:22px;word-break:break-word;overflow-wrap:anywhere;color:#101331">
<span class="tag-icon"><img alt="" width="18" height="18" src="${escapeHtml(base + 'list.png')}" style="vertical-align:middle;margin-right:8px;border:0"></span><b>${escapeHtml(list)}</b><span style="font-size:15px;color:#4c536b"> &nbsp;·&nbsp; ${permission}</span></td></tr></table>
</td><td class="art" width="241" valign="middle" align="right">${img(base + 'groceries.png', 241,'')}</td></tr></table></td></tr>
<tr><td class="main" style="padding:32px 32px 45px">
${tbl}><tr><td style="padding:0 8px">
<h2 class="how" style="margin:0 0 22px;${font}font-size:26px;line-height:32px;letter-spacing:-.6px;color:#101331">How to join</h2>
${step(1, signIn, address)}
${tbl}><tr><td class="gap" height="26" style="font-size:1px">&nbsp;</td></tr></table>
${step(2, 'Accept the invitation', 'Go to <strong style="color:#252948">Shopping List → My Lists</strong> and tap <strong style="color:#252948">Accept</strong>.')}
</td></tr><tr><td height="32" style="font-size:1px">&nbsp;</td></tr>
<tr><td class="get" style="border-radius:20px;padding:20px 28px 20px 24px" bgcolor="#f4f3ff">
${tbl}><tr><td valign="middle" class="badges">
<h2 style="margin:0 0 5px;font-size:23px;line-height:28px;letter-spacing:-.5px;${font}color:#101331">Get the NexDo app</h2>
<p style="margin:0 0 17px;font-size:16px;line-height:23px;${font}color:#4c536b">Scan the QR code or choose your store.</p>
${tbl} class="buttons" style="max-width:304px;table-layout:fixed"><tr><td width="45%" valign="middle"><a href="${ios}">${img(origin + '/email/welcome-v2/app-store-badge-official.png', 137,'Download on the App Store')}</a></td><td width="4%"></td><td width="51%" valign="middle"><a href="${android}">${img(base + 'play.png', 154,'Get it on Google Play')}</a></td></tr></table>
</td><td class="code" width="132" align="center" valign="middle"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td style="padding:3px;border-radius:13px;border:1px solid #e0ddf7" bgcolor="#ffffff"><a href="${download}">${img(base + 'download.png', 124,'Download NexDo')}</a></td></tr></table></td></tr></table>
</td></tr></table></td></tr></table>
<p class="below" style="margin:0;padding:26px 0 30px;${font}font-size:14px;line-height:20px;color:#4c536b">Need help?&nbsp; <a style="color:#552de5" href="mailto:${escapeHtml(support)}">${escapeHtml(support)}</a></p>
<!--[if mso]></td></tr></table><![endif]-->
</td></tr></table></body></html>`;
  return { subject, html, text };
}
