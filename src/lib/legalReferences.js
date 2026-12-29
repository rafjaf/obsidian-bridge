// Legal references as search terms. Taken from github.com/rafjaf/smartsort (MIT).
const ARTICLE = /(?<![\p{L}\p{N}])(?:art\.?|articles?|artikel(?:en)?)[\s_-]*(\d{1,4}(?:[-.:]\d{1,4})*)(?:[\s_]*(bis|ter|quater|quinquies)|([a-z]))?(?![\p{L}\p{N}])/gu;
const PARENTHESIZED_PARAGRAPH = /^[\s_]*\([\s_]*(\d{1,3})[\s_]*\)/u;
const LABELED_PARAGRAPH = /^[,\s_]*(?:§|(?:abs(?:atz)?|al(?:inea)?|lid|par(?:a(?:graph(?:e)?)?)?)\.?)[\s_]*(\d{1,3})(?![\p{L}\p{N}])/u;
const EU_ACT = /(?<![\p{L}\p{N}/])(\d{2,4}\/\d{1,4})(?:\/(?:ce|cee|ue|eg|eeg|eu|ec|eec))?(?![\p{L}\p{N}/])/gu;
const EU_CASE = /(?<![\p{L}\p{N}])([ctf])[\s_]*-[\s_]*(\d{1,5})\s*[/_]\s*(\d{2})(?![\p{L}\p{N}/])/gu;
const BE_CASE = /(?<![\p{L}\p{N}])([cpsdfgh])\.(\d{2})\.(\d{4})\.([fn])(?![\p{L}\p{N}])/gu;

export function legalReferences(text) {
  const s = text.normalize('NFKD').toLowerCase()
    .replace(/\p{M}/gu, '').replace(/[\p{Pd}\u2212]/gu, '-').replace(/[⁄∕]/gu, '/');
  const references = new Set();
  // An article number is ambiguous on its own, but the other words help. A
  // paragraph also contributes its article.
  for (const m of s.matchAll(ARTICLE)) {
    const article = `art:${m[1]}${m[2] ?? m[3] ?? ''}`;
    references.add(article);
    const following = s.slice(m.index + m[0].length, m.index + m[0].length + 30);
    const paragraph = following.match(PARENTHESIZED_PARAGRAPH) ?? following.match(LABELED_PARAGRAPH);
    if (paragraph) references.add(`${article}§${paragraph[1]}`);
  }
  for (const m of s.matchAll(EU_ACT)) references.add(`act:${m[1]}`);
  for (const m of s.matchAll(EU_CASE)) references.add(`case:${m[1]}-${Number(m[2])}/${m[3]}`);
  for (const m of s.matchAll(BE_CASE)) references.add(`case:${m[1]}.${m[2]}.${m[3]}.${m[4]}`);
  return references;
}
