import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, keyHeadings, planInsertion, applyInsertions, removeInsertions, plainTitle } from '../src/lib/markdown.js';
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
