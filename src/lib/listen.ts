export const languages = ['English', 'Spanish', 'Tamil', 'Hindi'] as const;
export const formats = ['Two-host podcast', 'Executive briefing', 'Deep dive', 'Single narrator'] as const;
export const podcastLimit = 20;
export const pdfLimit = 4 * 1024 * 1024;
export type Episode = {
  id: string;
  title: string;
  sourceUrl?: string | null;
  language: string;
  format: string;
  minutes: number;
  position: number;
  parts: { speaker: string; words: string; page: number; ready: boolean }[];
};
