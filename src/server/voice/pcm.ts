// Shared OpenAI output format: 24 kHz signed little-endian mono PCM.
const rate = 24000;
export const bytesPerSecond = rate * 2;

export function pcmWave(pcm: Buffer, size = pcm.length) {
  if (!size || size > pcm.length || size % 2) throw Error('Invalid speech');
  const wav = Buffer.alloc(44 + size);
  wav.write('RIFF');
  wav.writeUInt32LE(36 + size, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(bytesPerSecond, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(size, 40);
  pcm.copy(wav, 44, 0, size);
  return wav;
}
