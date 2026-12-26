// No IP lookup, coordinates, server zone or numeric offset. UTC is valid too.
export function browserZone(): string | undefined {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return zone && !/^[+-]/.test(zone) ? zone : undefined;
  } catch { return undefined; }
}

const key = (id: string) => 'nexdo:fixed-zone:' + id;
export function fixedZone(id: string): string | undefined {
  try {
    const zone = localStorage.getItem(key(id));
    if (!zone) return;
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return zone;
  } catch { return undefined; }
}
export function setFixedZone(id: string, zone?: string) {
  if (zone) localStorage.setItem(key(id), zone);
  else localStorage.removeItem(key(id));
}

export async function reconcileZone(user: {id:string; timeZone:string}, zone:string | undefined, signal:AbortSignal) {
  if (!zone || !user.id || !user.timeZone || zone === user.timeZone) return false;
  const response = await fetch('/api/settings', {
    method:'PATCH', signal, headers:{'Content-Type':'application/json'},
    body: JSON.stringify({timeZone:zone, expectedOwner:user.id, previousZone:user.timeZone}),
  });
  if (!response.ok) throw Error('Time zone sync failed');
  return true;
}
