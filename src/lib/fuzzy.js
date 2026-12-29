// Fuzzy matching that ignores case and accents.

/** Fold a string, keeping for each folded character its original index. */
export function fold(s) {
  let text = '';
  const map = [];
  let i = 0;
  for (const ch of s) {
    const f = ch.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[’‘]/g, "'").replace(/œ/g, 'oe').replace(/æ/g, 'ae');
    for (let k = 0; k < f.length; k++) map.push(i);
    text += f;
    i += ch.length;
  }
  return { text, map };
}

const isWordStart = (t, i) => i === 0 || !/[\p{L}\p{N}]/u.test(t[i - 1]);

/** Match one folded word; returns { score, at: [indexes] } or null. */
export function matchWord(word, t) {
  let best = null;
  for (let p = t.indexOf(word); p >= 0; p = t.indexOf(word, p + 1)) {
    const score = 100 + (isWordStart(t, p) ? 40 : 0) + (p === 0 ? 10 : 0) + 30 * (word.length / t.length);
    if (!best || score > best.score) best = { score, at: Array.from(word, (_, k) => p + k) };
  }
  if (best || word.length < 2) return best;
  // Letters in order, not necessarily adjacent. Scattered matches are noise:
  // either every jump lands on the start of a word, or the match is compact.
  for (let s = t.indexOf(word[0]); s >= 0; s = t.indexOf(word[0], s + 1)) {
    const at = [s];
    let loose = 0;
    for (let k = 1; k < word.length; k++) {
      let p = t.indexOf(word[k], at[k - 1] + 1);
      if (p < 0) { at.length = 0; break; }
      if (p !== at[k - 1] + 1 && !isWordStart(t, p)) {
        for (let q = p; q >= 0; q = t.indexOf(word[k], q + 1)) if (isWordStart(t, q)) { if (q - p < 12) p = q; break; }
        if (!isWordStart(t, p)) loose += p - at[k - 1] - 1;
      }
      at.push(p);
    }
    if (!at.length) break;
    if (loose && at.at(-1) - s > word.length * 1.6) continue;
    const score = 60 + (isWordStart(t, s) ? 20 : 0) - 6 * loose - 0.2 * (at.at(-1) - s);
    if (!best || score > best.score) best = { score, at };
  }
  return best;
}

export const queryWords = (q) => fold(q).text.split(/\s+/).filter(Boolean);

/**
 * Match all words against an item. Words may match the titles above it, but
 * at least one must match the item itself.
 */
export function matchItem(words, own, ancestors) {
  let score = 0;
  let hits = 0;
  const marks = new Set();
  for (const w of words) {
    const m = matchWord(w, own.text);
    if (m) {
      hits++;
      score += m.score;
      for (const i of m.at) marks.add(own.map[i]);
      continue;
    }
    const up = Math.max(0, ...ancestors.map((a) => matchWord(w, a.text)?.score || 0));
    if (!up) return null;
    score += up * 0.5;
  }
  return hits ? { score: score / words.length, marks } : null;
}
