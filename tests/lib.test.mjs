import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, keyHeadings, planInsertion, applyInsertions, removeInsertions, plainTitle } from '../src/lib/markdown.js';
import { analyse, rank } from '../src/lib/rank.js';
import { suggest } from '../src/lib/suggest.js';
import { AiError, endpoint, firstJson } from '../src/lib/ai.js';
import { headingPath, obsidianUri } from '../src/lib/obsidian.js';
import { fold, matchItem, matchWord, queryWords } from '../src/lib/fuzzy.js';

const render = (t) => (b, eol) => `${b} ${t}`.replace(/\n/g, eol);
const titles = (s) => parse(s).headings.map((h) => `${h.level}${h.title}`);
const keyOf = (s, title) => keyHeadings(parse(s).headings).find((h) => h.title === title).key;
function add(s, title, t = 'NEW') {
  const plan = planInsertion(s, title ? keyOf(s, title) : '', render(t));
  const r = applyInsertions(s, [plan]);
  assert.equal(removeInsertions(r.text, r.done), s, 'undo restores the note');
  return r.text;
}

test('headings: levels, closing marks, tags, code, comments, frontmatter', () => {
  assert.deepEqual(titles('---\na: 1\n# no\n---\n# A\n#tag\n## B ##\n```\n# no\n```\n    # no\n### C#\n%%\n# no\n%%\n<!--\n# no\n-->\n###### F\n####### no'),
    ['1A', '2B', '3C#', '6F']);
  assert.deepEqual(titles('- x\n  ```sh\n  # no\n  ```\n# A\n- ```\n  # no\n# B'), ['1A', '1B']);
  assert.deepEqual(titles('~~~\n```\n# no\n~~~\n# A\r\n## B\r\n'), ['1A', '2B']);
  assert.deepEqual(titles('Title\n===\ntext\n\n---\n\nSub\n---\n- item\n---\n'), ['1Title', '2Sub']);
  assert.deepEqual(titles('\uFEFF# A'), ['1A']);
  assert.deepEqual(titles('\uFEFF---\nx: 1\n---\n# A'), ['1A']);
  assert.deepEqual(titles('---\n\n# A'), ['1A']);
  assert.deepEqual(titles('##\n# A'), ['2', '1A']);
});

test('insertion goes before the first child, without adding blank lines', () => {
  assert.equal(add('# A\n\ntext\n\n## B\n\nb\n', 'A'), '# A\n\ntext\n- NEW\n\n## B\n\nb\n');
  assert.equal(add('# A\n## B\n', 'A'), '# A\n- NEW\n## B\n');
  assert.equal(add('# A\n\n\n## B\n', 'A'), '# A\n- NEW\n\n\n## B\n');
  assert.equal(add('# A\n#### Deep\n# B', 'A'), '# A\n- NEW\n#### Deep\n# B');
  assert.equal(add('# A\n## B\nb\n# C\n', 'B'), '# A\n## B\nb\n- NEW\n# C\n');
});

test('insertion continues an existing list, with its bullet', () => {
  assert.equal(add('# A\n\n- one\n\n## B', 'A'), '# A\n\n- one\n- NEW\n\n## B');
  assert.equal(add('# A\n* one\n\n\tmore\n', 'A'), '# A\n* one\n\n\tmore\n* NEW\n');
  assert.equal(add('# A\n1. one\n', 'A'), '# A\n1. one\n- NEW\n');
  assert.equal(add('# A\n- one\n\nafter\n', 'A'), '# A\n- one\n\nafter\n- NEW\n');
  assert.equal(add('# A\n\n* * *\n', 'A'), '# A\n\n* * *\n- NEW\n');
});

test('insertion in the note itself', () => {
  assert.equal(add('', ''), '- NEW\n');
  assert.equal(add('\n', ''), '- NEW\n');
  assert.equal(add('text', ''), 'text\n- NEW');
  assert.equal(add('# A\n', ''), '- NEW\n# A\n');
  assert.equal(add('\n# A\n', ''), '- NEW\n# A\n');
  assert.equal(add('---\nx: 1\n---\n# A\n', ''), '---\nx: 1\n---\n- NEW\n# A\n');
  assert.equal(add('---\nx: 1\n---', ''), '---\nx: 1\n---\n- NEW');
  assert.equal(add('\uFEFF# A', ''), '\uFEFF- NEW\n# A');
});

test('CRLF notes, and headings underlined with === or ---', () => {
  assert.equal(add('# A\r\n\r\nx\r\n## B\r\n', 'A', 'N\n\tM'), '# A\r\n\r\nx\r\n- N\r\n\tM\r\n## B\r\n');
  assert.equal(add('A\n===\nB\n---\n', 'A'), 'A\n===\n- NEW\n\nB\n---\n');
  assert.equal(add('A\n===\n\nB\n---\n', 'A'), 'A\n===\n- NEW\n\nB\n---\n');
  for (const s of ['A\n===\n', '\nA\n===\n', '\n\nA\n===\n']) {
    assert.ok(['- NEW\n\nA\n===\n'].includes(add(s, '')), s);
  }
});

test('duplicate headings have distinct, stable keys', () => {
  const s = '# A\n## X\n# B\n## X\n## X\n';
  const keys = keyHeadings(parse(s).headings).map((h) => h.key);
  assert.equal(new Set(keys).size, 5);
  const edited = `intro\n\n${s}`;
  assert.deepEqual(keyHeadings(parse(edited).headings).map((h) => h.key), keys);
  assert.equal(planInsertion('# Z\n', keys[0], render('x')), null);
  const r = applyInsertions(s, [planInsertion(s, keys[4], render('N'))]);
  assert.equal(r.text, '# A\n## X\n# B\n## X\n## X\n- N\n');
});

test('several insertions in one note, and undo after outside edits', () => {
  const s = '# A\n\n## B\n\n# C\n';
  const r = applyInsertions(s, ['', keyOf(s, 'C'), keyOf(s, 'A'), keyOf(s, 'B')].map((k) => planInsertion(s, k, render('N'))));
  assert.equal(r.text, '- N\n# A\n- N\n\n## B\n- N\n\n# C\n- N\n');
  assert.equal(removeInsertions(r.text, r.done), s);
  const one = applyInsertions(s, [planInsertion(s, keyOf(s, 'A'), render('hello'))]);
  assert.equal(removeInsertions(`intro\n\n${one.text}end`, one.done), `intro\n\n${s}end`);
  assert.equal(removeInsertions(one.text.replace('hello', 'hullo'), one.done), null);
});

test('display titles', () => {
  assert.equal(plainTitle('**Bold** [[Note|alias]] and [l](http://x) `c` snake_case_x *it*'), 'Bold alias and l c snake_case_x it');
});

test('fuzzy search', () => {
  const m = (q, s, up = []) => matchItem(queryWords(q), fold(s), up.map(fold));
  assert.ok(m('procedure', 'Procédure pénale'));
  assert.ok(m('PÉNALE proc', 'Procédure pénale'));
  assert.ok(m('prcdure', 'Procédure pénale'));
  assert.ok(m('pp', 'Procédure pénale'));
  assert.ok(m('oeuvre', 'Droits de l’œuvre'));
  assert.equal(m('xyz', 'Procédure pénale'), null);
  assert.equal(m('cat', 'Constitution, article cent'), null);
  assert.ok(m('cass moyen', 'Moyen nouveau', ['Cassation.md']));
  assert.equal(m('cass', 'Moyen nouveau', ['Cassation.md']), null);
  assert.ok(matchWord('moyen', 'moyen').score > matchWord('moyen', 'le moyen nouveau').score);
  assert.deepEqual([...m('ed', 'Procédure').marks], [4, 5]);
});

const NOTES = [
  ...analyse('Obligations.md', '# Prescription\n- Le délai court à partir de la connaissance du dommage par la victime.\n## Suspension\n- Texte assez long sur les époux et la suspension.\n# Vente\n- La garantie des vices cachés, art. 1641 du Code civil.\n'),
  ...analyse('Procédure/Appel.md', '# Recevabilité\n- Appel formé hors délai devant la cour.\n'),
];
const best = (text) => rank(NOTES, text)[0];

test('local ranking uses the text under headings, not only titles', () => {
  assert.equal(best('La victime avait connaissance de son dommage').item.name, 'Prescription');
  assert.match(best('La victime avait connaissance de son dommage').examples[0], /connaissance du dommage/);
  assert.equal(best('See art. 1641').item.name, 'Vente');
  assert.equal(best('suspension').item.name, 'Suspension');
  assert.equal(best('zzz').score, 0);
});

test('AI suggestions: choice, opening a branch, bad answers, failures', async () => {
  const about = { text: 'La victime avait connaissance de son dommage', title: 'Page' };
  const row = (messages, re) => Number(messages.at(-1).content.split('\n').find((l) => /^\d+\. /.test(l) && re.test(l)).split('.')[0]);
  const names = (r) => r.items.map((i) => i.name);

  let calls = 0;
  let r = await suggest(NOTES, about, async (m) => { calls++; return `<think>{"items":[1]}</think>\`\`\`json\n{"items":[${row(m, /> Vente"/)}],"expand":[],"reason":"Because {x}."}\n\`\`\``; });
  assert.deepEqual([names(r), r.reason, r.source, calls], [['Vente'], 'Because {x}.', 'ai', 1]);

  calls = 0;
  r = await suggest(NOTES, about, async () => { calls++; return '{"items":[999]}'; });
  assert.deepEqual([names(r), r.source, calls], [['Prescription'], 'local', 2]);
  assert.match(r.error, /expected form/);

  r = await suggest(NOTES, about, async () => { throw new AiError('Down.'); });
  assert.deepEqual([names(r), r.error], [['Prescription'], 'Down.']);
  await assert.rejects(suggest(NOTES, about, async () => { throw new DOMException('x', 'AbortError'); }), { name: 'AbortError' });
  assert.deepEqual((await suggest(NOTES, about, async () => '{"items":[]}')).items, []);
  assert.equal((await suggest(NOTES, about, null)).source, 'local');

  // A heading absent from the first list is offered once its branch is opened.
  const big = analyse('Big.md', `# Branch\n${Array.from({ length: 120 }, (_, i) => `## Sub ${i}\n- Contenu numéro ${i} tout à fait ordinaire\n`).join('')}`);
  const seen = [];
  r = await suggest([...NOTES, ...big], about, async (m) => {
    seen.push(m);
    if (seen.length === 1) { assert.ok(!/Sub 115"/.test(m[1].content)); return `{"items":[1],"expand":[${row(m, /"Big"/)}]}`; }
    return `{"items":[${row(m, /Sub 115"/)}],"reason":"r"}`;
  });
  assert.deepEqual(names(r), ['Sub 115']);
  assert.equal(seen[1].length, 4);
});

test('AI server addresses and answers', () => {
  const chat = '/chat/completions';
  for (const [given, want] of [['', 'https://api.openai.com/v1'], ['http://localhost:8080', 'http://localhost:8080/v1'], ['localhost:11434', 'http://localhost:11434/v1'],
    ['https://x.org/api/v3/', 'https://x.org/api/v3'], ['https://x.org/v1/chat/completions', 'https://x.org/v1'], ['x.org', 'https://x.org/v1']]) assert.equal(endpoint(given), want + chat);
  assert.deepEqual(firstJson('Sure {here}: {"a":"}\\"{"} done'), { a: '}"{' });
  assert.equal(firstJson('none'), null);
});

// How Obsidian 1.16 finds a heading (resolveSubpath in its code).
function obsidianFinds(headings, subpath) {
  const strip = (t) => t.replace(/[!"#$%&()*+,.:;<=>?@^`{|}~/[\]\\\r\n]/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  const parts = subpath.split('#').filter(Boolean);
  let r = 0;
  let level = 0;
  for (let i = 0; i < headings.length; i++) {
    if (headings[i].level > level && strip(headings[i].title) === strip(parts[r])) {
      level = headings[i].level;
      if (++r === parts.length) return i;
    }
  }
  return -1;
}
const opens = (headings, target) => {
  const { titles, at } = headingPath(headings, target);
  const file = new URL(obsidianUri({ vault: 'V', base: 'B' }, 'N.md', titles)).searchParams.get('file');
  const found = obsidianFinds(headings, file.slice(file.indexOf('#')));
  assert.equal(found, at, 'Obsidian goes where expected');
  return found;
};

test('Obsidian addresses reach repeated headings', () => {
  const { headings } = parse('# Jugement\n## Généralités\n## Autorité\n### Saisies\n#### Généralités\n# Astreinte: (x) [[y|z]]\n## Conditions\n# Saisies\n## Généralités\n### Généralités\n');
  const last = headings.length - 1;
  for (let i = 0; i <= last; i++) if (i !== 7) assert.equal(opens(headings, i), i, headings[i].title);
  // "Saisies" (level 1) comes after another "Saisies": the next line opens instead.
  assert.equal(opens(headings, 7), 8);
  assert.deepEqual(headingPath(headings, 0).titles, ['Jugement']);
  assert.equal(headingPath(parse('# ?').headings, 0).at, -1);
});
