// Local ranking of notes and headings for an excerpt, without AI. Inspired by
// github.com/rafjaf/smartsort: rare words matter most, legal references count
// more, and an item gets credit for its titles and, above all, for the lines of
// its own text that look most like the excerpt.
import { keyHeadings, parse, plainTitle } from './markdown.js';
import { legalReferences } from './legalReferences.js';

const ids = new Map(); // term -> number, to keep the index small
const isReference = []; // by number
// Chosen by taking excerpts out of real notes and checking where they rank.
export const P = { reference: 3, title: 1, parent: 0.5, lines: 5, decay: 0.7, common: 0.3 };

function terms(text) {
  const clean = text.replace(/\]\([^)]*\)/g, ']').replace(/<?https?:\/\/\S+/g, ' ');
  const plain = clean.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
  const found = new Set();
  const add = (term, ref) => {
    let id = ids.get(term);
    if (id === undefined) { id = ids.size; ids.set(term, id); isReference[id] = ref; }
    found.add(id);
  };
  for (const w of plain.match(/[\p{L}\d]{3,}/gu) ?? []) add(w, false);
  if (/\d/.test(clean)) for (const r of legalReferences(clean)) add(r, true);
  return Uint32Array.from(found);
}

/** Prepare a note for ranking. The result can be kept until the note changes. */
export function analyse(path, text) {
  const name = path.replace(/\.md$/i, '');
  const { lines, headings, bodyStart } = parse(text);
  const note = { path, heading: '', name, parent: null, children: [], title: terms(name), lines: [] };
  const byKey = new Map([['', note]]);
  const items = [note];
  let current = note;
  let n = bodyStart;
  const readUntil = (end) => {
    for (; n < end; n++) {
      const s = lines[n].text;
      if (s.trim().length > 20) current.lines.push({ terms: terms(s), text: s.trim().slice(0, 400) });
    }
  };
  for (const h of keyHeadings(headings)) {
    readUntil(h.line);
    n = h.last + 1;
    const parent = byKey.get(h.parentKey);
    current = { path, heading: h.key, name: plainTitle(h.title), parent, children: [], title: terms(h.title), lines: [] };
    parent.children.push(current);
    byKey.set(h.key, current);
    items.push(current);
  }
  readUntil(lines.length);
  return items;
}

/**
 * Rank all items of the analysed notes, best first: [{ item, score, examples }].
 * `skip` leaves out lines, to measure the quality of the ranking.
 */
export function rank(items, excerpt, skip = null) {
  const wanted = terms(excerpt);
  const weight = new Float64Array(ids.size);
  const frequency = new Map(Array.from(wanted, (id) => [id, 0]));
  for (const item of items) {
    const seen = new Set();
    const look = (list) => { for (const id of list) if (frequency.has(id)) seen.add(id); };
    look(item.title);
    for (const l of item.lines) if (l !== skip) look(l.terms);
    for (const id of seen) frequency.set(id, frequency.get(id) + 1);
  }
  for (const [id, count] of frequency) {
    if (!count || (!isReference[id] && count > items.length * P.common)) continue;
    weight[id] = Math.log((items.length + 1) / count) * (isReference[id] ? P.reference : 1);
  }
  const score = (list) => {
    let total = 0;
    for (const id of list) total += weight[id];
    return total / Math.sqrt(Math.max(3, list.length));
  };
  const titles = new Map();
  const results = items.map((item) => {
    const own = score(item.title);
    const up = item.parent ? titles.get(item.parent) : 0;
    titles.set(item, Math.max(own, up * 0.7));
    const top = []; // the best lines, best first
    for (const l of item.lines) {
      if (l === skip) continue;
      const s = score(l.terms);
      if (!s) continue;
      const at = top.findIndex((v) => s > v.score);
      top.splice(at < 0 ? top.length : at, 0, { score: s, text: l.text });
      if (top.length > P.lines) top.pop();
    }
    const lines = top.reduce((sum, v, i) => sum + v.score * P.decay ** i, 0);
    return { item, score: P.title * own + P.parent * up + lines, examples: top.slice(0, 2).map((v) => v.text) };
  });
  return results.sort((a, b) => b.score - a.score);
}
