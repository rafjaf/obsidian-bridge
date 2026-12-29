// Addresses that open a note in Obsidian, at the right heading.
//
// Obsidian takes a path of headings (Note#One#Two) but reads it loosely: it
// goes to the first heading called One, then to the first later one called Two
// that has a deeper level, even outside One. A path of real parents can thus
// lead elsewhere if a title occurs twice. Conversely, any earlier heading may
// serve as a stepping stone, which makes nearly all headings reachable.

// Obsidian ignores these characters, and case, when it compares titles.
const comparable = (t) => t.replace(/[!"#$%&()*+,.:;<=>?@^`{|}~/[\]\\\r\n]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
// These would be read as part of the address.
const linkable = (t) => t.replace(/[:#|^\\\r\n]|%%|\[\[|\]\]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Shortest path of titles that Obsidian resolves to the heading `target` (an
 * index in `headings`). If there is none, the path leads to the nearest
 * heading that can be reached. Returns { titles, at }.
 */
export function headingPath(headings, target) {
  const names = headings.map((h) => comparable(h.title));
  const from = new Map(); // reachable heading -> previous step
  const queue = [-1];
  for (const step of queue) {
    const level = step < 0 ? 0 : headings[step].level;
    const seen = new Set();
    for (let i = step + 1; i < headings.length; i++) {
      if (headings[i].level <= level || !names[i] || seen.has(names[i])) continue;
      seen.add(names[i]);
      if (!from.has(i)) { from.set(i, step); queue.push(i); }
    }
    if (from.has(target)) break;
  }
  // At equal distance, prefer the heading below: it is part of the target's text.
  const distance = (i) => Math.abs(headings[i].line - headings[target].line) + (i < target ? 0.5 : 0);
  let at = target;
  if (!from.has(target)) {
    at = -1;
    for (const i of from.keys()) if (at < 0 || distance(i) < distance(at)) at = i;
  }
  const titles = [];
  for (let i = at; i >= 0; i = from.get(i)) titles.unshift(headings[i].title);
  return { titles, at };
}

export function obsidianUri({ vault, base }, path, titles = []) {
  const file = [base, path.replace(/\.md$/i, '')].filter(Boolean).join('/');
  const target = [file, ...titles.map(linkable)].join('#');
  return `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(target)}`;
}
