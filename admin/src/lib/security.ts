// More of these is good news or neutral; the rest are worth a look when they jump.
const neutral = new Set(['signIns', 'signUps', 'adminSignIns']);

/**
 * Whether a Security overview tile is "above normal". It needs both a real number and a real jump over
 * the week before, so 2 against an average of 0.3 is not shouted about.
 */
export function unusual(tile: { key: string; last24h: number; dailyAverage7d: number }) {
  return !neutral.has(tile.key) && tile.last24h >= 5 && tile.last24h >= Math.max(tile.dailyAverage7d * 2, 1);
}
