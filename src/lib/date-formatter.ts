const formats = new Map<string, Intl.DateTimeFormat>();

export function dateFormatter(locale: string, options: Intl.DateTimeFormatOptions) {
  // Never pin an implicit device time zone after travel.
  if (!options.timeZone) return new Intl.DateTimeFormat(locale, options);
  const key = locale + JSON.stringify(options);
  let formatter = formats.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    if (formats.size >= 128) formats.delete(formats.keys().next().value!);
    formats.set(key, formatter);
  }
  return formatter;
}
