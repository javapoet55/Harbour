import { execFile } from 'node:child_process';
import { blockedInput } from '@/lib/prompt-policy';

export type PdfText = { pages: { page: number; text: string }[] };
let active = 0;

// Never use user filenames, write uploads to disk or pass app credentials to Poppler.
export async function readPdf(data: Buffer): Promise<PdfText | 'restricted' | 'invalid' | 'busy'> {
  if (active >= 2) return 'busy';
  active++;
  try {
    const text = await new Promise<string>((resolve, reject) => {
      const args = ['-enc', 'UTF-8', '-', '-'];
      const linux = process.platform === 'linux';
      const child = execFile(linux ? '/usr/bin/prlimit' : 'pdftotext',
        linux ? ['--as=268435456', '--cpu=5', '--', '/usr/bin/pdftotext', ...args] : args,
        { encoding: 'utf8', timeout: 8000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024,
          env: { NODE_ENV: 'production', PATH: '/usr/bin:/usr/local/bin:/opt/homebrew/bin', LANG: 'C.UTF-8' } },
        (error, stdout, stderr) => {
          if (error || /Syntax Error|Command Line Error/i.test(stderr)) reject(new Error('PDF unavailable'));
          else resolve(stdout);
        });
      child.stdin?.on('error', () => { /* Wait for process exit on early pipe closure. */ });
      child.stdin?.end(data);
    });
    const pages = text.split('\f').map((value, i) => ({ page: i + 1, text: value.trim() }))
      .filter(p => p.text);
    if (!pages.length || pages.at(-1)!.page > 200 || text.length > 60000 || !/[\p{L}\p{N}]/u.test(text))
      return 'invalid';
    if (blockedInput(text) || blockedInput(pages)) return 'restricted';
    return { pages };
  } catch {
    return 'invalid';
  } finally {
    active--;
  }
}
