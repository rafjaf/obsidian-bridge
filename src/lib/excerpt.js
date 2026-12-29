// Turn clipboard content (HTML if available, else plain text) into Markdown
// blocks, then into one list item.

const BLOCK = new Set(('ADDRESS ARTICLE ASIDE BLOCKQUOTE CENTER DD DETAILS DIV DL DT FIELDSET FIGCAPTION FIGURE FOOTER FORM '
  + 'H1 H2 H3 H4 H5 H6 HEADER HR LEGEND LI MAIN NAV OL P PRE SECTION SUMMARY TABLE TBODY TD TFOOT TH THEAD TR UL').split(' '));
const BLOCK_SELECTOR = [...BLOCK].join(',').toLowerCase();
const SKIP = new Set('SCRIPT STYLE HEAD TITLE META LINK NOSCRIPT TEMPLATE IMG SVG PICTURE VIDEO AUDIO CANVAS IFRAME OBJECT BUTTON SELECT INPUT TEXTAREA'.split(' '));

function escapeText(s) {
  s = s
    .replace(/\\(?=[\\`*_{}[\]()#+\-.!|~=$<>])/g, '\\\\')
    .replace(/[*`]/g, '\\$&')
    .replace(/(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\_')
    .replace(/<(?=[a-z/!?])/gi, '\\<')
    .replace(/\[(?=\[|\^|[^[\]]*\]\()/g, '\\[')
    .replace(/~~|==|%%/g, (m) => `\\${m[0]}\\${m[1]}`)
    .replace(/(^|\s)#(?=[^\s#]*\p{L})/gu, '$1\\#');
  return /\$\S[^$]*\$/.test(s) ? s.replace(/\$/g, '\\$') : s;
}

// Stop a line of text from being read as a heading, list, quote or rule.
const escapeLineStart = (line) => line
  .replace(/^(\s*)(#{1,6}(?=\s|$)|[-+](?=\s|$)|>|-{3,}\s*$|={3,}\s*$|~{3,})/, '$1\\$2')
  .replace(/^(\s*\d{1,9})([.)])(?=\s|$)/, '$1\\$2');

function wrap(mark, content) {
  return content.split(/(\n{2,})/).map((part) => {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(part);
    return m[2] ? `${m[1]}${mark}${m[2]}${mark}${m[3]}` : part;
  }).join('');
}

function inline(node, ctx) {
  let out = '';
  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      let s = child.data;
      if (ctx.keepNewlines) {
        s = s.replace(/[ \t\f]*(\r?\n)[ \t\f\r\n]*/g, (m) => (m.split('\n').length > 2 ? '\n\n' : '\n')).replace(/[ \t\f]+/g, ' ');
      } else {
        s = s.replace(/[ \t\r\n\f]+/g, ' ');
      }
      out += escapeText(s);
    } else if (child.nodeType === 1) {
      out += inlineElement(child, ctx);
    }
  }
  return out;
}

function inlineElement(el, ctx) {
  const tag = el.tagName.toUpperCase();
  if (SKIP.has(tag) || el.style?.display === 'none') return '';
  if (tag === 'BR') return '\n';
  if (el.classList.contains('Apple-converted-space')) return ' ';
  if (tag === 'CODE' || tag === 'KBD' || tag === 'SAMP') {
    const s = el.textContent.replace(/\s+/g, ' ');
    if (!s.trim()) return s;
    const ticks = '`'.repeat(1 + Math.max(0, ...(s.match(/`+/g) || []).map((t) => t.length)));
    return ticks.length > 1 ? `${ticks} ${s} ${ticks}` : ticks + s + ticks;
  }
  const weight = el.style?.fontWeight || '';
  const bold = weight ? /^(bold|bolder|[6-9]00)$/.test(weight) : tag === 'B' || tag === 'STRONG';
  const slant = el.style?.fontStyle || '';
  const italic = slant ? /^(italic|oblique)/.test(slant) : ['I', 'EM', 'CITE', 'DFN', 'VAR'].includes(tag);
  const strike = ['S', 'DEL', 'STRIKE'].includes(tag);
  const mark = tag === 'MARK';
  const inner = {
    ...ctx, bold: ctx.bold || bold, italic: ctx.italic || italic, strike: ctx.strike || strike, mark: ctx.mark || mark,
  };
  let s = inline(el, inner);
  if (BLOCK.has(tag)) s = ` ${s} `;
  if (tag === 'Q') s = `"${s}"`;
  if ((tag === 'SUP' || tag === 'SUB') && s.trim()) s = `<${tag.toLowerCase()}>${s}</${tag.toLowerCase()}>`;
  if (tag === 'A') s = link(el, s, ctx);
  if (mark && !ctx.mark) s = wrap('==', s);
  if (strike && !ctx.strike) s = wrap('~~', s);
  if (italic && !ctx.italic) s = wrap('*', s);
  if (bold && !ctx.bold) s = wrap('**', s);
  return s;
}

function link(el, label, ctx) {
  const href = el.getAttribute('href');
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(label.replace(/\s*\n\s*/g, ' '));
  if (!href || !m[2]) return label;
  let url;
  try { url = new URL(href, ctx.baseUrl || undefined); } catch { return label; }
  if (!/^(https?|mailto|obsidian|file):$/.test(url.protocol)) return label;
  const target = url.href.replace(/[()<>\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
  if (el.textContent.trim() === href || el.textContent.trim() === url.href) return `${m[1]}<${target}>${m[3]}`;
  const text = m[2].replace(/\\?([[\]])/g, '\\$1');
  return `${m[1]}[${text}](${target})${m[3]}`;
}

function paragraphs(raw) {
  return raw.split(/\n[ \t]*(?:\n[ \t]*)+/)
    .map((p) => p.split('\n').map((l) => escapeLineStart(l.replace(/ {2,}/g, ' ').trim())).filter(Boolean).join('\n'))
    .filter(Boolean)
    .map((text) => ({ type: 'text', text }));
}

const indent = (s) => s.replace(/\n(?!\n|$)/g, '\n\t');

function join(blocks, tight) {
  return blocks.reduce((out, b, i) => out + (i ? (tight && b.type === 'list' ? '\n' : '\n\n') : '') + b.text, '');
}

function listBlock(el, ctx) {
  const ordered = el.tagName.toUpperCase() === 'OL';
  let n = Number.parseInt(el.getAttribute('start'), 10);
  if (Number.isNaN(n)) n = 1;
  const items = [];
  for (const li of el.children) {
    const blocks = toBlocks(li, ctx);
    if (!blocks.length) continue;
    // A list nested directly in a list belongs to the previous item.
    if (/^[OU]L$/i.test(li.tagName) && items.length) {
      items[items.length - 1] += indent(`\n${listBlock(li, ctx).text}`);
      continue;
    }
    items.push(`${ordered ? `${n++}.` : '-'} ${indent(join(blocks, true))}`);
  }
  return { type: 'list', ordered, text: items.join('\n') };
}

function tableBlocks(el, ctx) {
  const rows = [...el.rows].map((r) => [...r.cells]);
  const width = Math.max(0, ...rows.map((r) => r.length));
  const complex = rows.length < 2 || width < 2 || el.querySelector('table, ul, ol, pre, blockquote');
  if (complex) return rows.flat().flatMap((c) => toBlocks(c, ctx));
  const line = (cells) => `| ${Array.from({ length: width }, (_, i) => cells[i] ?? '').join(' | ')} |`;
  const text = rows.map((r) => line(r.map((c) => join(toBlocks(c, ctx)).replace(/\n+/g, '<br>').replace(/\|/g, '\\|'))));
  text.splice(1, 0, line(Array(width).fill('---')));
  return [{ type: 'table', text: text.join('\n') }];
}

function toBlocks(root, ctx) {
  const blocks = [];
  let run = '';
  const flush = () => { blocks.push(...paragraphs(run)); run = ''; };
  for (const node of root.childNodes) {
    if (node.nodeType === 3) { run += inline({ childNodes: [node] }, ctx); continue; }
    if (node.nodeType !== 1) continue;
    const tag = node.tagName.toUpperCase();
    if (SKIP.has(tag) || node.style?.display === 'none') continue;
    if (!BLOCK.has(tag) && !node.querySelector(BLOCK_SELECTOR)) { run += inlineElement(node, ctx); continue; }
    flush();
    if (tag === 'HR') continue;
    if (tag === 'UL' || tag === 'OL') {
      const list = listBlock(node, ctx);
      if (list.text) blocks.push(list);
    } else if (tag === 'TABLE') {
      blocks.push(...tableBlocks(node, ctx));
    } else if (tag === 'PRE') {
      const code = node.textContent.replace(/\r\n?/g, '\n').replace(/^\n|\n$/g, '');
      const fence = '`'.repeat(Math.max(3, ...(code.match(/`+/g) || []).map((t) => t.length + 1)));
      if (code.trim()) blocks.push({ type: 'code', text: `${fence}\n${code}\n${fence}` });
    } else if (tag === 'BLOCKQUOTE') {
      const text = join(toBlocks(node, ctx));
      if (text) blocks.push({ type: 'quote', text: text.replace(/^/gm, '> ').replace(/^> $/gm, '>') });
    } else if (/^H[1-6]$/.test(tag)) {
      // A real heading would change the structure of the note: use bold.
      const title = inline(node, { ...ctx, bold: true });
      blocks.push(...paragraphs(wrap('**', title.replace(/\s*\n\s*/g, ' '))));
    } else {
      blocks.push(...toBlocks(node, ctx));
    }
  }
  flush();
  return blocks;
}

function plainBlocks(text) {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd());
  const full = lines.filter(Boolean);
  if (full.length && /^[-*+] /.test(full[0]) && full.every((l) => /^(\s*[-*+] |\s+\S)/.test(l))) {
    return [{ type: 'list', text: full.join('\n').replace(/^[*+](?= )/gm, '-') }];
  }
  return lines.join('\n').split(/\n{2,}/).map((p) => p.replace(/^\n+|\n+$/g, '')).filter((p) => p.trim())
    .map((p) => ({ type: 'text', text: p.trimStart().replace(/^(\s*)(#{1,6}(?:\s|$))/gm, '$1\\$2') }));
}

/** Clipboard content to Markdown blocks. `baseUrl` resolves relative links. */
export function toMarkdownBlocks({ html, text }, baseUrl) {
  if (html?.trim()) {
    const body = new DOMParser().parseFromString(html, 'text/html').body;
    // Some extensions put raw text in the HTML version, where line breaks
    // would be lost: keep them if the plain text confirms they matter.
    const keepNewlines = !body.querySelector(`br,${BLOCK_SELECTOR}`) && /\n/.test((text || '').trim());
    const blocks = toBlocks(body, { baseUrl, keepNewlines });
    if (blocks.length) return blocks;
  }
  return plainBlocks(text || '');
}

/** Render blocks as one list item (or as the list itself, if it is one). */
export function renderBullet(blocks, bullet, eol) {
  const only = blocks.length === 1 && blocks[0].type === 'list' && !blocks[0].ordered;
  const out = only
    ? blocks[0].text.replace(/^-(?= )/gm, bullet)
    : `${bullet} ${indent(join(blocks, true))}`;
  return out.replace(/\n/g, eol);
}
