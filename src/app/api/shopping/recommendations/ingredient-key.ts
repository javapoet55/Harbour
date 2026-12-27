// Compare grocery identities independently of how the recipe measures them.
// Keep forms such as garlic powder, dried cilantro and coriander seeds distinct.
export function ingredientKey(value: string): string {
  const name = value.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
  if (/^(?:fresh )?garlic(?: cloves?)?$|^cloves? of (?:fresh )?garlic$/.test(name)) return 'garlic';
  if (/^(?:fresh )?(?:cilantro(?: leaves)?|coriander leaves)$/.test(name)) return 'cilantro';
  if (/^(?:fresh )?ginger(?: root)?$/.test(name)) return 'ginger';
  if (/^chicken thighs?$/.test(name)) return 'chicken thigh';
  if (/^onions?$/.test(name)) return 'onion';
  if (/^(?:ground )?(?:cumin|turmeric|black pepper)$/.test(name)) return name.replace(/^ground /, '');
  if (name === 'turmeric powder') return 'turmeric';
  if (name === 'coriander powder') return 'ground coriander';
  return name;
}
