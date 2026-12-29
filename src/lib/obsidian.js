/**
 * Obsidian URI of a note, or of a heading in it. Obsidian resolves a chain of
 * headings (Note#Parent#Child), which tells apart equal titles under
 * different parents.
 */
export function obsidianUri({ vault, base }, path, titles) {
  const file = [base, path.replace(/\.md$/i, '')].filter(Boolean).join('/');
  // Characters that have a meaning in links are ignored by Obsidian's matching.
  const clean = (t) => t.replace(/[#|^:\\]|%%|\[\[|\]\]/g, ' ').replace(/\s+/g, ' ').trim();
  const target = [file, ...titles.map(clean).filter(Boolean)].join('#');
  return `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(target)}`;
}
