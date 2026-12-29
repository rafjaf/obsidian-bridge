// Turn the index of notes into a tree, and compute the visible rows.
import { plainTitle } from './markdown.js';
import { fold, matchItem, queryWords } from './fuzzy.js';

const MAX_MATCHES = 300;
const { compare } = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function node(key, kind, title, parent, extra) {
  const n = { key, kind, title, parent, children: [], folded: fold(title), ...extra };
  parent?.children.push(n);
  return n;
}

export function buildTree(index) {
  const root = { key: '', kind: 'root', children: [], parent: null };
  const nodes = new Map();
  const add = (...args) => { const n = node(...args); nodes.set(n.key, n); return n; };

  const folderOf = (path) => {
    const cut = path.lastIndexOf('/');
    if (cut < 0) return root;
    const dir = path.slice(0, cut);
    return nodes.get(`d:${dir}`) || add(`d:${dir}`, 'folder', dir.slice(dir.lastIndexOf('/') + 1), folderOf(dir), { path: dir });
  };

  for (const [path, { headings }] of index) {
    const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '');
    const note = add(`n:${path}`, 'note', name, folderOf(path), { path, heading: '' });
    for (const h of headings) {
      add(note.key + h.key, 'heading', plainTitle(h.title) || '(empty heading)', nodes.get(note.key + h.parentKey),
        { path, heading: h.key, raw: h.title, level: h.level });
    }
  }
  const sort = (n) => {
    n.children.sort((a, b) => (b.kind === 'folder') - (a.kind === 'folder') || compare(a.title, b.title));
    for (const c of n.children) if (c.kind === 'folder') sort(c);
  };
  sort(root);
  return { root, nodes };
}

export function ancestors(n) {
  const list = [];
  for (let p = n.parent; p && p.kind !== 'root'; p = p.parent) list.push(p);
  return list;
}

/** Rows to show: { node, depth, open, marks?, context? }. */
export function visibleRows({ root, nodes }, expanded, query, searchExpanded) {
  const rows = [];
  const words = queryWords(query);
  if (!words.length) {
    const walk = (n, depth) => {
      for (const c of n.children) {
        const open = expanded.has(c.key);
        rows.push({ node: c, depth, open });
        if (open) walk(c, depth + 1);
      }
    };
    walk(root, 0);
    return { rows, total: 0, best: null };
  }

  let matches = [];
  for (const n of nodes.values()) {
    const m = matchItem(words, n.folded, ancestors(n).map((a) => a.folded));
    if (m) matches.push({ node: n, ...m });
  }
  const total = matches.length;
  matches.sort((a, b) => b.score - a.score);
  matches = matches.slice(0, MAX_MATCHES);
  const found = new Map(matches.map((m) => [m.node, m]));
  const path = new Set(matches.flatMap((m) => ancestors(m.node)));
  const walk = (n, depth, all) => {
    for (const c of n.children) {
      if (!all && !found.has(c) && !path.has(c)) continue;
      // Matching descendants are always shown; a click shows the others too.
      const full = searchExpanded.has(c.key);
      const m = found.get(c);
      rows.push({ node: c, depth, open: full || path.has(c), marks: m?.marks, context: !m });
      if (full || path.has(c)) walk(c, depth + 1, full);
    }
  };
  walk(root, 0, false);
  return { rows, total, best: matches[0]?.node.key ?? null };
}
