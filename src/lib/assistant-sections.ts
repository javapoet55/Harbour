export function splitSectionItem(value: string): string[] {
  // The server already supplies one item per task or fact. Sentence punctuation,
  // rank numbers, and visual line wrapping must never create extra list rows.
  const base = value.trim().replace(/\s+/g, ' ');
  return base ? [base] : [];
}

export function normalizeSectionTitle(title: string): string {
  return title.trim().slice(0, 60) || 'Details';
}
