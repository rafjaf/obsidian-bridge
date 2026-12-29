// Pure text functions: find the headings of a note, and insert or remove
// excerpts. Every change is a plain insertion at an offset, so the rest of the
// note is never reformatted.

const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))??(?:[ \t]+#+)?[ \t]*$/;
const FENCE = /^(\s*)((?:(?:[-*+]|\d+[.)])[ \t]+)*)(`{3,}|~{3,})(.*)$/;
const LIST_ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)/;
const TOP_BULLET = /^ {0,3}([-*+])(?:[ \t]|$)/;

export function splitLines(text) {
  const lines = [];
  const re = /\r\n|\n|\r/g;
  let start = 0;
  for (let m; (m = re.exec(text)); start = re.lastIndex) {
    lines.push({ start, end: m.index, text: text.slice(start, m.index) });
  }
  lines.push({ start, end: text.length, text: text.slice(start) });
  return lines;
}

export const detectEol = (text) => (/\r\n/.test(text) ? '\r\n' : '\n');

/**
 * Parse the headings Obsidian would show in its outline.
 * `line` is the first line of the heading, `last` its last line (they differ
 * for headings underlined with === or ---).
 */
export function parse(text) {
  const lines = splitLines(text.replace(/^\uFEFF/, ' ')); // same length: offsets stay valid
  const headings = [];
  let i = 0;
  let bodyStart = 0;
  if (/^\s?---[ \t]*$/.test(lines[0].text) && !/^ ---/.test(text)) {
    const close = lines.findIndex((l, n) => n > 0 && /^(---|\.\.\.)[ \t]*$/.test(l.text));
    if (close > 0) i = bodyStart = close + 1;
  }
  let fence = null; // { char, size, nested }
  let comment = null; // closing token of a multi-line comment
  let para = -1; // first line of the current paragraph
  for (; i < lines.length; i++) {
    const s = lines[i].text;
    if (fence) {
      const m = /^\s*(`{3,}|~{3,})[ \t]*$/.exec(s);
      if (m && m[1][0] === fence.char && m[1].length >= fence.size) { fence = null; continue; }
      // A fence opened inside a list item ends with that item.
      if (!(fence.nested && /^\S/.test(s))) continue;
      fence = null;
    }
    if (comment) {
      if (s.includes(comment)) comment = null;
      continue;
    }
    if (!s.trim()) { para = -1; continue; }
    const f = FENCE.exec(s);
    if (f && !(f[3][0] === '`' && f[4].includes('`'))) {
      fence = { char: f[3][0], size: f[3].length, nested: Boolean(f[1] || f[2]) };
      para = -1;
      continue;
    }
    const open = /^\s*(%%|<!--)/.exec(s);
    if (open) {
      const token = open[1] === '%%' ? '%%' : '-->';
      if (!s.slice(open[0].length).includes(token)) comment = token;
      para = -1;
      continue;
    }
    const h = ATX.exec(s);
    if (h) {
      headings.push({ level: h[1].length, title: (h[2] || '').trim(), line: i, last: i });
      para = -1;
      continue;
    }
    const setext = para >= 0 && /^ {0,3}(=+|-+)[ \t]*$/.exec(s);
    if (setext) {
      const title = lines.slice(para, i).map((l) => l.text.trim()).join(' ');
      headings.push({ level: setext[1][0] === '=' ? 1 : 2, title, line: para, last: i });
      para = -1;
      continue;
    }
    if (para < 0 && !/^(\s{4}|\t)/.test(s) && !LIST_ITEM.test(s) && !/^\s*[>|]/.test(s)) para = i;
    else if (LIST_ITEM.test(s) || /^\s*>/.test(s)) para = -1;
  }
  return { lines, headings, bodyStart };
}

/** Give each heading a key that survives edits elsewhere in the note. */
export function keyHeadings(headings) {
  const stack = [{ level: 0, key: '', seen: new Map() }];
  return headings.map((h) => {
    while (stack.at(-1).level >= h.level) stack.pop();
    const parent = stack.at(-1);
    const id = `${h.level}:${h.title}`;
    const n = parent.seen.get(id) || 0;
    parent.seen.set(id, n + 1);
    const key = `${parent.key}\n${id}:${n}`;
    stack.push({ level: h.level, key, seen: new Map() });
    return { ...h, key, parentKey: parent.key };
  });
}

/** Bullet character of the list that ends at line `n`, or null. */
function trailingBullet(lines, first, n) {
  for (let i = n; i >= first; i--) {
    const s = lines[i].text;
    if (!s.trim()) continue;
    const m = TOP_BULLET.exec(s);
    if (m) return /^ {0,3}([-*_])([ \t]*\1){2,}[ \t]*$/.test(s) ? null : m[1];
    if (!/^(\t| {2,})/.test(s)) return null;
  }
  return null;
}

/**
 * Where and what to insert so that an excerpt lands at the end of the item's
 * own text, before its first sub-heading. `headingKey` is '' for the note
 * itself. `render(bullet, eol)` returns the excerpt as a list item.
 * Returns null if the heading no longer exists.
 */
export function planInsertion(text, headingKey, render) {
  const { lines, headings, bodyStart } = parse(text);
  const eol = detectEol(text);
  let first = bodyStart;
  let next;
  if (headingKey === '') {
    next = headings[0];
  } else {
    const keyed = keyHeadings(headings);
    const at = keyed.findIndex((h) => h.key === headingKey);
    if (at < 0) return null;
    first = keyed[at].last + 1;
    next = keyed[at + 1];
  }
  const limit = next ? next.line : lines.length;
  let last = limit - 1;
  while (last >= first && !lines[last].text.replace('\uFEFF', '').trim()) last--;

  const hasContent = last >= first;
  const bullet = (hasContent && trailingBullet(lines, first, last)) || null;
  const block = render(bullet || '-', eol);
  // No blank lines are added, except before a heading underlined with === or
  // ---: its text would otherwise become part of the bullet.
  const underlined = next && next.last > next.line;
  if (!hasContent && first === 0) {
    const bom = text.startsWith('\uFEFF') ? 1 : 0;
    const onBlankLine = /^[ \t]*[\r\n]/.test(text.slice(bom));
    return { offset: bom, insert: block + (onBlankLine ? '' : eol) + (underlined && limit < 2 ? eol : '') };
  }
  // `last` is now the item's last line of text, or the heading line itself.
  return { offset: lines[last].end, insert: eol + block + (underlined && limit - last === 1 ? eol : '') };
}

/** Apply several insertions; returns the new text and what undo needs. */
export function applyInsertions(text, plans) {
  let out = '';
  let pos = 0;
  const done = [];
  for (const { offset, insert } of [...plans].sort((a, b) => a.offset - b.offset)) {
    out += text.slice(pos, offset);
    done.push({ offset: out.length, insert, before: out.slice(-80) });
    out += insert;
    pos = offset;
  }
  return { text: out + text.slice(pos), done };
}

/**
 * Remove earlier insertions, even if the note was edited elsewhere since.
 * Returns null if an inserted excerpt can no longer be found intact.
 */
export function removeInsertions(text, done) {
  for (const { offset, insert, before } of [...done].reverse()) {
    let at = -1;
    if (text.startsWith(insert, offset) && text.slice(0, offset).endsWith(before)) {
      at = offset;
    } else {
      const found = [];
      for (let p = text.indexOf(insert); p >= 0; p = text.indexOf(insert, p + 1)) found.push(p);
      const sameContext = found.filter((p) => text.slice(0, p).endsWith(before));
      const pool = sameContext.length ? sameContext : found;
      if (pool.length === 1) at = pool[0];
      else if (sameContext.length) at = pool.reduce((a, b) => (Math.abs(b - offset) < Math.abs(a - offset) ? b : a));
    }
    if (at < 0) return null;
    text = text.slice(0, at) + text.slice(at + insert.length);
  }
  return text;
}

/** Heading text without Markdown markup, for display. */
export function plainTitle(raw) {
  return raw
    .replace(/!?\[\[([^\]|]*)(?:\|([^\]]*))?\]\]/g, (_, link, alias) => alias || link)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__|~~|==)(?=\S)(.+?)\1/g, '$2')
    .replace(/(^|[^\p{L}\p{N}\\])([*_])(?=\S)(.+?)\2(?![\p{L}\p{N}])/gu, '$1$3')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/\\([\\`*_{}[\]()#+\-.!|~=$<>])/g, '$1')
    .trim();
}
