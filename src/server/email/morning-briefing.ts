import type { TodaySnapshotData } from '@/lib/schedule-intelligence';
import { formatTime } from '@/lib/time';
import { EMAIL_LOGO_PATH, emailAppUrl, escapeHtml, fontStack } from './template';

const tokens = /https?:\/\/[^\s<>"']+|(?<!\w)(?:\+?1[ .-]?)?(?:\(\d{3}\)|\d{3})[ .-]\d{3}[ .-]\d{4}(?!\w)/gi;
const linkStyle = 'color:#284bc8;text-decoration:underline;word-break:break-word';

function webLink(raw: string) {
  try {
    const url = new URL(raw);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* Render malformed URLs as plain text. */ }
}

function linkedText(text: string) {
  let html = '', offset = 0;
  for (const match of text.matchAll(tokens)) {
    const raw = match[0];
    const href = /^http/i.test(raw) ? webLink(raw) : 'tel:' + raw.replace(/[^\d+]/g, '');
    html += escapeHtml(text.slice(offset, match.index)) + (href
      ? `<a style="${linkStyle}" href="${escapeHtml(href)}">${escapeHtml(raw)}</a>` : escapeHtml(raw));
    offset = match.index + raw.length;
  }
  return html + escapeHtml(text.slice(offset));
}

type Entry = TodaySnapshotData['timeline'][number];

// The timeline is chronological. Group overlapping podcast reminders with episode links.
function podcastGroups(entries: Entry[]) {
  const groups: { entries: Entry[]; end: number; urls: Set<string> }[] = [];
  for (const entry of entries) {
    if (entry.allDay || entry.deadlineOnly || !entry.endAt || !/\bpodcast\b/i.test(entry.title)) continue;
    const urls = Array.from(entry.title.matchAll(tokens), m => webLink(m[0])).filter((url): url is string => !!url);
    const start = Date.parse(entry.startAt), end = Date.parse(entry.endAt);
    if (!urls.length || end <= start) continue;
    let group = groups.at(-1);
    if (!group || start >= group.end) {
      group = { entries: [], end, urls: new Set() };
      groups.push(group);
    }
    group.entries.push(entry);
    group.end = Math.max(group.end, end);
    urls.forEach(url => group.urls.add(url));
  }
  return groups.filter(group => group.entries.length > 1);
}

export function renderMorningBriefing(today: TodaySnapshotData, preview: string) {
  const { timeZone } = today;
  const date = new Date(today.generatedAt);
  const day = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long', month: 'long', day: 'numeric' }).format(date);
  const zone = new Intl.DateTimeFormat('en-US', { timeZone, timeZoneName: 'longGeneric' }).formatToParts(date).find(p => p.type === 'timeZoneName')?.value.replace(/ Time$/, ' time');
  const dateline = [day, zone].filter(Boolean).join(' · ');
  const time = (at: string) => formatTime(new Date(at), timeZone).replace(/^12:00 PM$/, 'Noon');
  const groups = podcastGroups(today.timeline);
  const grouped = new Set(groups.flatMap(group => group.entries.map(entry => entry.id)));
  const schedule = today.timeline.filter(entry => !grouped.has(entry.id)).map(entry => ({
    when: entry.allDay ? 'All day' : (entry.deadlineOnly ? 'Due ' : '') + time(entry.startAt),
    title: entry.title,
  }));
  const alerts = today.attention.map(item => ({
    label: item.id === 'overdue' ? `${today.overdue} overdue task${today.overdue === 1 ? '' : 's'}` : item.title,
    detail: item.explanation,
    links: [] as string[],
  }));
  for (const group of groups) {
    const first = time(group.entries[0].startAt), last = time(group.entries[group.entries.length - 1].startAt);
    alerts.push({ label: first === last ? first : `${first}–${last}`,
      detail: `${group.entries.length} overlapping podcast reminders, ${group.urls.size} episode${group.urls.size === 1 ? '' : 's'}.`,
      links: [...group.urls] });
  }
  const app = emailAppUrl();
  const empty = groups.length ? 'See podcast reminders below.' : 'Nothing scheduled today.';
  const rows = schedule.map(row => `<tr><td valign="top" style="width:78px;padding:10px 8px 10px 0;border-bottom:1px solid #e4e7ef;color:#59647a;font-size:14px">${escapeHtml(row.when)}</td><td style="padding:10px 0;border-bottom:1px solid #e4e7ef;overflow-wrap:anywhere">${linkedText(row.title)}</td></tr>`).join('');
  const alertHtml = alerts.map(({ label, detail, links }) => `<p style="margin:8px 0 0"><strong>${linkedText(label)}</strong> · ${linkedText(detail)}${links.length ? '<br>' + links.map((url, i) => `<a style="${linkStyle}" href="${escapeHtml(url)}">Listen to episode ${i + 1}</a>`).join(' · ') : ''}</p>`).join('');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Your morning briefing</title></head>
<body style="margin:0;background:#f4f5fa;font-family:${fontStack};color:#141634">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${escapeHtml(preview)}${'&#847;&zwnj;&nbsp;'.repeat(60)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#f4f5fa"><tr><td align="center" style="padding:16px">
<!--[if mso]><table role="presentation" width="580"><tr><td><![endif]-->
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" bgcolor="#ffffff" style="max-width:580px;border:1px solid #e0e4ee;border-radius:16px"><tr><td style="padding:28px;font:16px/1.45 ${fontStack};color:#141634">
<img src="${escapeHtml(app + EMAIL_LOGO_PATH)}" width="105" alt="NexDo" style="display:block;border:0">
<p style="margin:27px 0 3px;color:#59647a">${escapeHtml(dateline)}</p><h1 style="margin:0 0 20px;font-size:29px;line-height:1.18">Your morning briefing</h1>
<h2 style="margin:0 0 8px;font-size:17px">Today’s schedule</h2>
${rows ? `<table width="100%" cellspacing="0" cellpadding="0">${rows}</table>` : `<p>${empty}</p>`}
${alerts.length ? `<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:18px"><tr><td bgcolor="#fff7e9" style="padding:12px 16px;border-left:3px solid #bf801e"><h2 style="margin:0;font-size:17px">Needs attention</h2>${alertHtml}</td></tr></table>` : ''}
<table role="presentation" cellspacing="0" cellpadding="0" style="margin-top:18px"><tr><td bgcolor="#304bdd" style="border-radius:6px;mso-padding-alt:10px 18px"><a href="${escapeHtml(app)}/" style="display:inline-block;padding:10px 18px;color:#fff;text-decoration:none;font-weight:bold">Open NexDo</a></td></tr></table>
</td></tr></table><!--[if mso]></td></tr></table><![endif]--></td></tr></table></body></html>`;
  const text = ['NexDo', dateline, 'Your morning briefing', 'Today’s schedule',
    ...(schedule.length ? schedule.map(row => `${row.when} — ${row.title}`) : [empty]),
    ...(alerts.length ? ['Needs attention', ...alerts.map(a => [`${a.label} · ${a.detail}`, ...a.links.map((url, i) => `Listen to episode ${i + 1}: ${url}`)].join('\n'))] : []),
    `Open NexDo: ${app}/`].join('\n\n');
  return { html, text };
}
