// End-to-end test in headless Chrome (no dependencies):
//   CHROME="/path/to/Google Chrome for Testing" node tests/e2e.mjs [screenshot folder]
// Branded Chrome no longer loads unpacked extensions from the command line, so
// use Chrome for Testing. The Selected Folder is simulated with the
// origin-private file system, which has the same API but no folder picker.
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const EXT = path.resolve(import.meta.dirname, '..');
const shots = process.argv[2];
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const PAGE = `<!doctype html><title>Test page</title>
<p id="p1">The <b>first</b> paragraph, with a <a href="/doc?x=(1)">link</a>.</p><p id="p2">12. Second <i>paragraph</i>.</p>
<p id="blocked">Blocked</p><p id="cite">Quoted</p><iframe src="/frame"></iframe>
<script>document.addEventListener('copy', (e) => {
  const a = getSelection().anchorNode, id = (a?.closest ? a : a?.parentElement)?.closest('p')?.id, s = String(getSelection());
  if (id === 'blocked') e.preventDefault();
  if (id === 'cite') { e.preventDefault(); e.clipboardData.setData('text/plain', '"' + s + '" (Cass., 2026)');
    e.clipboardData.setData('text/html', '"' + s + '" (<a href="https://e.org/a">Cass.</a>, <i>Pas.</i>, 2026)'); }
});</script>`;
// A page with selectable text served through Chrome's PDF viewer.
const content = 'BT /F1 20 Tf 72 600 Td (Copied from the PDF viewer) Tj ET';
const pdfObjects = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
];
let pdf = '%PDF-1.4\n';
const pdfOffsets = pdfObjects.map((object, i) => {
  const offset = pdf.length;
  pdf += `${i + 1} 0 obj\n${object}\nendobj\n`;
  return `${String(offset).padStart(10, '0')} 00000 n \n`;
});
pdf += `xref\n0 6\n0000000000 65535 f \n${pdfOffsets.join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
const ai = { requests: [], answer: null }; // simulated AI server
const server = http.createServer(async (q, r) => {
  if (q.url === '/fixture.pdf') {
    r.writeHead(200, { 'content-type': 'application/pdf' });
    r.end(pdf);
    return;
  }
  if (q.url.startsWith('/v1/')) {
    let body = '';
    for await (const chunk of q) body += chunk;
    ai.requests.push({ url: q.url, key: q.headers.authorization, ...JSON.parse(body) });
    const [status, content] = await Promise.resolve(ai.requests.at(-1)).then(ai.answer).catch((e) => [500, `Test error: ${e.message}`]);
    r.writeHead(status, { 'content-type': 'application/json' });
    r.end(JSON.stringify(status === 200 ? { choices: [{ message: { content } }] } : { error: { message: content } }));
    return;
  }
  r.setHeader('content-type', 'text/html; charset=utf-8');
  r.end(q.url === '/frame' ? '<p id="f">Inside a frame</p>' : PAGE);
}).listen(0);
const origin = `http://localhost:${server.address().port}`;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'obsidian-bridge-'));
const chrome = spawn(process.env.CHROME, ['--headless=new', '--remote-debugging-pipe', `--user-data-dir=${profile}`,
  '--no-first-run', '--window-size=1300,900', '--enable-unsafe-extension-debugging', `--load-extension=${EXT}`, `--disable-extensions-except=${EXT}`, `${origin}/`], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
async function until(what, fn, ms = 5000) {
  for (const end = Date.now() + ms; ;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`Timeout: ${what}`);
    await sleep(50);
  }
}

let failed = false;
try {
  // Chrome restricts Extensions.triggerAction to a debugging pipe. Messages
  // on the pipe are NUL-delimited and can span multiple chunks.
  const pending = new Map();
  let remainder = '';
  chrome.stdio[4].setEncoding('utf8').on('data', (chunk) => {
    const messages = (remainder + chunk).split('\0');
    remainder = messages.pop();
    for (const data of messages) {
      const m = JSON.parse(data);
      pending.get(m.id)?.(m);
      pending.delete(m.id);
    }
  });
  let id = 0;
  const send = (method, params = {}, sessionId = undefined) => new Promise((resolve, reject) => {
    const requestId = ++id;
    const timer = setTimeout(() => {
      pending.delete(requestId);
      reject(new Error(`Timeout: ${method}`));
    }, 15000);
    pending.set(requestId, (m) => {
      clearTimeout(timer);
      if (m.error) reject(new Error(`${method}: ${m.error.message}`));
      else resolve(m.result);
    });
    chrome.stdio[3].write(JSON.stringify({ id: requestId, method, params, sessionId }) + '\0');
  });
  const target = (test) => until('target', async () => (await send('Target.getTargets')).targetInfos.find(test));
  const attach = async (t) => (await send('Target.attachToTarget', { targetId: t.targetId, flatten: true })).sessionId;
  const run = async (session, expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true }, session);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };
  const shot = async (session, name, dark = false) => {
    if (!shots) return;
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: dark ? 'dark' : 'light' }] }, session);
    await sleep(250);
    const { data } = await send('Page.captureScreenshot', { format: 'png' }, session);
    fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64'));
  };
  const check = async (name, fn) => {
    try { await fn(); console.log(`ok   ${name}`); } catch (e) { failed = true; console.log(`FAIL ${name}\n${e.message}`); }
  };

  const sw = await target((t) => t.type === 'service_worker' && t.url.endsWith('/src/background.js'));
  const base = sw.url.replace('src/background.js', '');
  const page = await attach(await target((t) => t.url === `${origin}/`));

  // Setup page, opened on install: used here to seed the folder.
  const setupTarget = await target((t) => t.url === `${base}src/setup.html`);
  const setup = await attach(setupTarget);
  await until('setup page', () => run(setup, 'Boolean(document.getElementById("shortcut")?.textContent)'));
  await run(setup, `(async () => {
    const top = await navigator.storage.getDirectory();
    globalThis.dir = await top.getDirectoryHandle('Droit', { create: true });
    globalThis.put = async (p, text) => {
      const parts = p.split('/'), name = parts.pop(); let d = dir;
      for (const x of parts) d = await d.getDirectoryHandle(x, { create: true });
      const w = await (await d.getFileHandle(name, { create: true })).createWritable(); await w.write(text); await w.close();
    };
    globalThis.cat = async (p) => { const parts = p.split('/'), name = parts.pop(); let d = dir;
      for (const x of parts) d = await d.getDirectoryHandle(x); return (await (await d.getFileHandle(name)).getFile()).text(); };
    await put('Cassation.md', '---\\ntags: x\\n---\\n# Moyens\\n\\n- Ancien\\n\\n## Moyen nouveau\\n\\n## Moyen mixte\\n\\nTexte.\\n### Critères\\n# Procédure\\n');
    await put('Civil/Prescription.md', '# Délais\\n## Suspension\\n');
    await put('Civil/Baux/Bail commercial.md', 'Texte sans titre');
    await put('.obsidian/hidden.md', '# no'); await put('Notes.txt', 'no');
    const store = await import('./lib/store.js');
    await store.setFolder(dir);
    await chrome.storage.local.set({ vault: 'My Vault', base: 'Notes/Droit' });
  })()`);
  await send('Page.reload', {}, setup);
  await until('setup reload', () => run(setup, 'document.getElementById("vault")?.value === "My Vault"').catch(() => false));
  await shot(setup, 'setup');

  await check('choosing the folder: vault detected or path suggested; fields are saved', async () => {
    const choose = async (folder) => {
      await run(setup, `(async () => {
        const top = await navigator.storage.getDirectory();
        const dir = await top.getDirectoryHandle('${folder}', { create: true });
        if ('${folder}' === 'My Vault') await dir.getDirectoryHandle('.obsidian', { create: true });
        dir.requestPermission = async () => 'granted';
        window.showDirectoryPicker = async () => dir;
        document.getElementById('choose').click();
      })()`);
      await until('folder', () => run(setup, `document.getElementById('folder-state').textContent.includes('“${folder}”')`));
      return run(setup, '["vault", "base"].map((i) => document.getElementById(i).value)');
    };
    const saved = () => run(setup, 'chrome.storage.local.get(["vault", "base"])');
    assert.deepEqual(await choose('My Vault'), ['My Vault', '']);
    assert.deepEqual(await choose('Plain folder'), ['', 'Plain folder']);
    assert.deepEqual(await choose('Droit'), ['Droit', '']); // has a .obsidian folder too
    await run(setup, `for (const [i, v] of [['vault', ' My Vault '], ['base', '/Notes/Droit/']]) {
      const el = document.getElementById(i); el.value = v; el.dispatchEvent(new Event('change')); }`);
    await until('fields saved', async () => { const v = await saved(); return v.vault === 'My Vault' && v.base === 'Notes/Droit'; });
  });

  const tabId = await run(setup, `chrome.tabs.query({ url: '${origin}/*' }).then((t) => t[0].id)`);
  await run(setup, `chrome.tabs.update(${tabId}, { active: true }).then(() => 0)`);
  // The toolbar icon; the keyboard shortcut triggers the same action.
  const pressIcon = async () => {
    const { targetInfos } = await send('Target.getTargets', { filter: [{ type: 'tab' }] });
    await send('Extensions.triggerAction', { id: new URL(base).host, targetId: targetInfos.find((t) => t.url === `${origin}/`).targetId });
  };
  const isPanel = (t) => t.url.includes('/src/panel.html');
  const panelOpen = async () => (await send('Target.getTargets')).targetInfos.some(isPanel);
  await pressIcon();
  let panel = await attach(await target(isPanel));
  const $ = (code) => run(panel, code);
  const rows = () => $('[...document.querySelectorAll(".row")].map((r) => "  ".repeat(r.getAttribute("aria-level") - 1) + r.querySelector(".title").textContent)');
  const row = (title) => `[...document.querySelectorAll(".row")].find((r) => r.querySelector(".title").textContent === ${JSON.stringify(title)})`;
  const click = (title, part = '.title') => $(`${row(title)}.querySelector('${part}').click()`);
  const button = (b) => $(`document.getElementById('${b}').click()`);
  const enabled = (b) => $(`!document.getElementById('${b}').disabled`);
  const status = () => $('document.getElementById("status").textContent');
  const preview = (value) => until(`preview for ${value}`, async () => (await status()).includes(value));
  const clipboard = () => $('import("./lib/clipboard.js").then((c) => c.readClipboard())');
  const copy = (text, html = '') => $(`import('./lib/clipboard.js').then((c) => {
    c.writeClipboard(${JSON.stringify({ text, html })});
    document.dispatchEvent(new PointerEvent('pointerenter'));
  })`);
  const snack = (re) => until(`message ${re}`, () => $(`document.getElementById('snackbar').classList.contains('show') && ${re}.test(document.getElementById('snackbar').textContent)`));
  const cat = (p) => run(setup, `(async () => { const top = await navigator.storage.getDirectory(); let d = await top.getDirectoryHandle('Droit');
    const parts = ${JSON.stringify(p)}.split('/'), n = parts.pop(); for (const x of parts) d = await d.getDirectoryHandle(x);
    return (await (await d.getFileHandle(n)).getFile()).text(); })()`);
  const put = (p, text) => run(setup, `(async () => { const top = await navigator.storage.getDirectory(); const d = await top.getDirectoryHandle('Droit');
    const w = await (await d.getFileHandle(${JSON.stringify(p)}, { create: true })).createWritable(); await w.write(${JSON.stringify(text)}); await w.close(); })()`);
  const select = (from, to = from, session = page) => run(session, `(() => { const r = document.createRange(); r.setStartBefore(document.querySelector('${from}').firstChild);
    r.setEndAfter(document.querySelector('${to}').lastChild); getSelection().removeAllRanges(); getSelection().addRange(r); })()`);

  await check('tree: folders, notes, nested headings; hidden and other files ignored', async () => {
    await until('tree', async () => (await rows()).length === 2);
    assert.deepEqual(await rows(), ['Civil', 'Cassation']);
    for (const t of ['Civil', 'Baux', 'Cassation', 'Moyens', 'Moyen mixte', 'Prescription']) await click(t, '.chevron');
    assert.deepEqual(await rows(), ['Civil', '  Baux', '    Bail commercial', '  Prescription', '    Délais',
      'Cassation', '  Moyens', '    Moyen nouveau', '    Moyen mixte', '      Critères', '  Procédure']);
  });
  await check('expand and collapse all folders and headings while preserving ticked items', async () => {
    assert.equal(await $('Boolean(document.querySelector("#suggest + #expand-all + #collapse-all"))'), true);
    await click('Critères');
    await button('collapse-all');
    assert.deepEqual(await rows(), ['Civil', 'Cassation']);
    await click('Civil', '.chevron');
    await click('Cassation', '.chevron');
    assert.deepEqual(await rows(), ['Civil', '  Baux', '  Prescription', 'Cassation', '  Moyens', '  Procédure']);
    await button('expand-all');
    assert.deepEqual(await rows(), ['Civil', '  Baux', '    Bail commercial', '  Prescription', '    Délais',
      '      Suspension', 'Cassation', '  Moyens', '    Moyen nouveau', '    Moyen mixte', '      Critères', '  Procédure']);
    assert.equal(await $(`${row('Critères')}.querySelector('.check').checked`), true);
    await click('Délais', '.chevron');
    await button('clear');
  });
  await check('buttons are greyed out until text and items are selected', async () => {
    await copy(' \t\n ', '<p><img src="data:,"></p>');
    assert.equal(await enabled('append'), false);
    assert.equal(await enabled('undo'), false);
    await click('Moyens');
    assert.equal(await enabled('append'), false);
    assert.equal(await enabled('clear'), true);
    await select('#p1', '#p2');
    await until('append enabled', () => enabled('append'));
    await run(page, 'getSelection().removeAllRanges()');
    await until('append disabled', async () => !(await enabled('append')));
  });
  await check('the toolbar icon hides the side bar, then shows it again as it was', async () => {
    const shown = await rows();
    for (let i = 0; i < 2; i++) {
      await pressIcon();
      await until('side bar closed', async () => !(await panelOpen()));
      await sleep(300);
      assert.equal(await panelOpen(), false);
      await pressIcon();
      panel = await attach(await target(isPanel));
      await until('same tree', async () => (await rows().catch(() => [])).length === shown.length);
      await sleep(300);
      assert.equal(await panelOpen(), true);
    }
    assert.deepEqual(await rows(), shown);
    assert.equal(await $('document.querySelectorAll(".check:checked").length'), 1);
  });
  const before = await cat('Cassation.md');
  await check('append rich text to several items at once, before the first child', async () => {
    await select('#p1', '#p2');
    for (const t of ['Moyen nouveau', 'Moyen mixte', 'Bail commercial', 'Cassation']) await click(t);
    await until('append enabled', () => enabled('append'));
    await shot(panel, 'panel-light');
    await shot(panel, 'panel-dark', true);
    await button('append');
    await snack('/Appended to 5 items/');
    // Some Chrome versions copy spaces next to inline formatting as NBSP.
    const normalized = async (path) => (await cat(path)).replaceAll('\u00a0', ' ');
    const item = `- The **first** paragraph, with a [link](${origin}/doc?x=%281%29). 12. Second *paragraph*.`;
    assert.equal(await normalized('Cassation.md'), `---\ntags: x\n---\n${item}\n# Moyens\n\n- Ancien\n${item}\n\n## Moyen nouveau\n${item}\n\n## Moyen mixte\n\nTexte.\n${item}\n### Critères\n# Procédure\n`);
    assert.equal(await normalized('Civil/Baux/Bail commercial.md'), `Texte sans titre\n${item}`);
  });
  await check('undo restores the notes exactly', async () => {
    await until('undo enabled', () => enabled('undo'));
    await button('undo');
    await snack('/Removed from 5 items/');
    assert.equal(await cat('Cassation.md'), before);
    assert.equal(await cat('Civil/Baux/Bail commercial.md'), 'Texte sans titre');
    await until('undo disabled', async () => !(await enabled('undo')));
    await button('clear');
    assert.equal(await $('document.querySelectorAll(".check:checked").length'), 0);
  });
  await check('text modified by a copy handler is what gets appended', async () => {
    await click('Critères');
    await select('#cite');
    await preview('Quoted');
    await until('append enabled', () => enabled('append'));
    await button('append');
    await snack('/Appended to 1 item\\./');
    assert.ok((await cat('Cassation.md')).includes('### Critères\n- "Quoted" ([Cass.](https://e.org/a), *Pas.*, 2026)\n# Procédure\n'));
  });
  await check('failed copy: nothing written, clipboard restored', async () => {
    const now = await cat('Cassation.md');
    await select('#blocked');
    await preview('Blocked');
    await button('append');
    await snack('/Nothing was appended/');
    assert.equal(await cat('Cassation.md'), now);
    assert.equal((await clipboard()).text, '"Quoted" (Cass., 2026)');
  });
  await check('text selected in a frame', async () => {
    await run(page, 'getSelection().removeAllRanges()');
    const frame = `document.querySelector('iframe').contentWindow`;
    await run(page, `${frame}.getSelection().selectAllChildren(${frame}.document.getElementById('f'))`);
    await preview('Inside a frame');
    await button('append');
    await until('text in file', async () => (await cat('Cassation.md')).includes('2026)\n- Inside a frame\n# Procédure'));
  });
  await check('changes made outside the extension show up; missing items are unticked', async () => {
    await put('Cassation.md', '# Moyens\n## Nouveau titre\n');
    await until('new heading', async () => (await rows()).includes('    Nouveau titre'), 6000);
    assert.equal(await $('document.querySelectorAll(".check:checked").length'), 0);
    await put('Ajout.md', '');
    await until('new note', async () => (await rows()).includes('Ajout'), 6000);
  });
  await check('undo refuses when the excerpt is gone', async () => {
    await button('undo');
    await snack('/Cannot undo/');
    assert.equal(await cat('Cassation.md'), '# Moyens\n## Nouveau titre\n');
  });
  await check('AI button: suggestion, stop, failure, and no AI', async () => {
    await run(page, 'getSelection().removeAllRanges(); document.querySelector("iframe").contentWindow.getSelection().removeAllRanges()');
    await until('greyed out', async () => !(await enabled('suggest')));
    const old = await cat('Civil/Prescription.md');
    await put('Autre.md', '# Paragraphes\n- The second paragraph is filed here already.\n# Reste\n');
    await select('#p2');
    await until('AI button enabled', () => enabled('suggest'));
    const ticked = () => $('[...document.querySelectorAll(".row.checked .title")].map((e) => e.textContent)');
    await button('suggest');
    await snack('/no AI is set up/');
    assert.deepEqual(await ticked(), ['Paragraphes']);

    for (const [f, v] of [['aiUrl', origin], ['aiModel', 'test-model'], ['aiKey', 'secret']]) {
      await run(setup, `{ const e = document.getElementById('${f}'); e.value = '${v}'; e.dispatchEvent(new Event('change')); }`);
      await until('saved', () => run(setup, `chrome.storage.local.get('${f}').then((o) => o.${f} === '${v}')`));
    }
    ai.answer = () => [200, 'OK'];
    await until('test button', () => run(setup, '!document.getElementById("test").disabled'));
    await run(setup, 'document.getElementById("test").click()');
    await until('connection tested', () => run(setup, 'document.getElementById("ai-state").textContent.includes("answers")'));
    await run(setup, 'document.getElementById("ai-state").scrollIntoView({ block: "center" })');
    await shot(setup, 'setup-ai');

    ai.requests.length = 0;
    ai.answer = ({ messages }) => [200, `{"items":[${messages[1].content.match(/^(\d+)\. .*> Délais"/m)[1]}],"expand":[],"reason":"It is about time limits."}`];
    await click('Civil', '.chevron'); // closed: the suggestion must open it again
    await button('suggest');
    await snack('/Ticked “Délais”\\. It is about time limits\\./');
    assert.deepEqual(await ticked(), ['Délais']);
    await shot(panel, 'panel-ai');
    const [q] = ai.requests;
    assert.deepEqual([q.url, q.key, q.model, ai.requests.length], ['/v1/chat/completions', 'Bearer secret', 'test-model', 1]);
    assert.match(q.messages[1].content, /12\. Second paragraph/);
    assert.match(q.messages[1].content, /filed here already/);

    let release;
    ai.answer = () => new Promise((resolve) => { release = () => resolve([200, '{"items":[1]}']); });
    await button('suggest');
    await until('request', () => release);
    assert.equal(await $('document.getElementById("suggest").classList.contains("working")'), true);
    await button('suggest');
    release();
    await sleep(200);
    assert.deepEqual(await ticked(), ['Délais']);
    assert.equal(await $('document.getElementById("suggest").classList.contains("working")'), false);

    ai.answer = () => [401, 'Wrong key'];
    await button('suggest');
    await snack('/refused the request: Wrong key/');
    assert.deepEqual(await ticked(), ['Paragraphes']);
    assert.equal(await cat('Civil/Prescription.md'), old);
    await button('clear');
  });
  await check('fuzzy search, highlighting and ×', async () => {
    const type = (v) => $(`{ const i = document.getElementById('search'); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input')); }`);
    const unfiltered = await rows();
    await type('delai presc');
    await until('results', async () => (await rows()).length === 3);
    const matchingPath = ['Civil', '  Prescription', '    Délais'];
    assert.deepEqual(await rows(), matchingPath);
    await button('expand-all');
    assert.ok((await rows()).includes('      Suspension'));
    await button('collapse-all');
    assert.deepEqual(await rows(), matchingPath);
    await type('sspnsion');
    await until('results', async () => (await rows()).includes('      Suspension'));
    assert.equal(await $('document.querySelectorAll("mark").length > 0'), true);
    await shot(panel, 'panel-search');
    await button('search-clear');
    assert.equal(await $('document.getElementById("search").value'), '');
    assert.deepEqual(await rows(), unfiltered);
  });
  await check('Obsidian address points at the heading', async () => {
    await $('globalThis.realUpdate = chrome.tabs.update; chrome.tabs.update = async (id, o) => { globalThis.opened = o.url; }; 0');
    await click('Nouveau titre', '.open');
    assert.equal(await until('address', () => $('globalThis.opened')),
      `obsidian://open?vault=My%20Vault&file=${encodeURIComponent('Notes/Droit/Cassation#Nouveau titre')}`);
    await $(`chrome.tabs.update = globalThis.realUpdate; chrome.tabs.update(${tabId}, { url: 'obsidian-bridge-test://x' }).then(() => 0, () => 0)`);
    await sleep(400);
    assert.equal(await run(page, 'location.href'), `${origin}/`);
  });
  await check('HTML conversion', async () => {
    const md = (html, text = '') => $(`import('./lib/excerpt.js').then((m) => m.renderBullet(m.toMarkdownBlocks({ html: ${JSON.stringify(html)}, text: ${JSON.stringify(text)} }, 'https://e.org/d/'), '-', '\\n'))`);
    const cases = [
      ['<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>', '- a\n\t- b\n- c'],
      ['<p>x</p><ol start="3"><li>a</li><li>b</li></ol>', '- x\n\t3. a\n\t4. b'],
      ['<h2>Title <b>x</b></h2><p>y</p>', '- **Title x** y'],
      ['<b style="font-weight:normal"><p>a <span style="font-style:italic;font-weight:700">b </span>c</p></b>', '- a ***b*** c'],
      ['<table><tr><th>a</th><th>b|c</th></tr><tr><td>1</td><td>2</td></tr></table>', '- | a | b\\|c |\n\t| --- | --- |\n\t| 1 | 2 |'],
      ['<pre>a\n  b</pre>', '- ```\n\ta\n\t  b\n\t```'],
      ['<blockquote><p>a</p><p>b</p></blockquote>', '- > a b'],
      ['a<br>b<br><br>c', '- a b c'],
      ['a [...] 5 * 3 #tag [[x]] snake_case _y_ &lt;b&gt;', '- a [...] 5 \\* 3 \\#tag \\[[x]] snake_case \\_y\\_ \\<b>'],
      ['<p># no</p><p>- no</p>', '- \\# no - no'],
      ['<div>1</div><p>2. x</p><ul><li><p>a</p><p>b</p></li></ul><p>c</p>', '- 1 2. x\n\t- a b\n\n\tc'],
      ['<a href="rel">r</a><script>1</script><img src="x"><a href="javascript:1">j</a>', '- [r](https://e.org/d/rel)j'],
    ];
    for (const [html, want] of cases) assert.equal(await md(html), want);
    assert.equal(await md('"One.\n\nTwo" (<i>Pas.</i>)', '"One.\n\nTwo" (Pas.)'), '- "One. Two" (*Pas.*)');
    assert.equal(await md('', '# a\r\nb\r\n\r\nc'), '- \\# a b c');
  });
  await check('side bar follows its page, stays off other tabs', async () => {
    await send('Page.navigate', { url: `${origin}/other` }, page);
    await until('page', () => run(page, 'location.pathname === "/other" && document.readyState === "complete"').catch(() => false));
    await sleep(300);
    await click('Ajout');
    await select('#p2');
    await preview('Second paragraph');
    await until('append enabled', () => enabled('append'));
    const other = await run(setup, `chrome.tabs.create({ url: '${origin}/tab2' }).then((t) => chrome.sidePanel.getOptions({ tabId: t.id }))`);
    assert.equal(other.path, undefined);
    const state = async () => { try { return await $('document.visibilityState'); } catch { return 'closed'; } };
    await until('side bar hidden', async () => (await state()) !== 'visible');
    await run(setup, `chrome.tabs.update(${tabId}, { active: true }).then(() => 0)`);
    panel = await attach(await target((t) => t.url.includes('/src/panel.html')));
    await until('side bar back', async () => (await state()) === 'visible');
    await until('items still ticked', async () => (await $('document.querySelectorAll(".check:checked").length')) === 1);
  });
  await check('clipboard fallback uses current plain text and leaves clipboard data intact', async () => {
    await run(page, 'getSelection().removeAllRanges()');
    await button('clear');
    await copy('Clipboard preview');
    await until('clipboard shown', async () => /clipboard/i.test(await status()) && !(await enabled('suggest')));
    assert.equal(await enabled('append'), false);
    await click('Ajout');
    await until('clipboard append enabled', () => enabled('append'));
    const saved = await $(`import('./lib/clipboard.js').then((c) => {
      c.writeClipboard({ text: 'Current clipboard text', html: '<b>Different rich copy</b>' });
      const saved = c.readClipboard();
      document.getElementById('append').click();
      return saved;
    })`);
    await until('clipboard text in note', async () => (await cat('Ajout.md')) === '- Current clipboard text\n');
    await until('clipboard append finished', () => enabled('append'));
    assert.equal(saved.text, 'Current clipboard text');
    assert.match(saved.html, /Different rich copy/);
    assert.deepEqual(await clipboard(), saved);
  });
  await check('clearing the clipboard just before Append writes nothing', async () => {
    const before = await cat('Ajout.md');
    await $(`import('./lib/clipboard.js').then((c) => {
      c.writeClipboard({ text: '' });
      document.getElementById('append').click();
    })`);
    await snack('/Nothing was appended/');
    assert.equal(await enabled('append'), false);
    assert.equal(await cat('Ajout.md'), before);
  });
  await check('clipboard append works from the PDF viewer', async () => {
    await send('Page.navigate', { url: `${origin}/fixture.pdf` }, page);
    await until('PDF viewer', () => run(page, 'location.pathname === "/fixture.pdf" && document.contentType === "application/pdf"').catch(() => false));
    await until('PDF selection unavailable', async () => /copy text from (the PDF|this page)/i.test(await status()));
    assert.equal(await enabled('append'), false);
    const before = await cat('Ajout.md');
    // Focus the viewer, then select and copy using the platform shortcuts.
    await send('Page.bringToFront', {}, page);
    await until('PDF text copied', async () => {
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, x: 400, y: 260, button: 'left', clickCount: 1 }, page);
      }
      for (const [letter, command] of [['A', 'SelectAll'], ['C', 'Copy']]) {
        const key = { modifiers: process.platform === 'darwin' ? 4 : 2, key: letter.toLowerCase(), code: `Key${letter}`, windowsVirtualKeyCode: letter.charCodeAt(0) };
        await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...key, commands: [command] }, page);
        await send('Input.dispatchKeyEvent', { type: 'keyUp', ...key }, page);
      }
      await sleep(150);
      return (await clipboard()).text === 'Copied from the PDF viewer';
    });
    await until('PDF clipboard append enabled', () => enabled('append'));
    assert.match(await status(), /clipboard/i);
    assert.equal(await enabled('suggest'), false);
    await button('append');
    await until('PDF text in note', async () => (await cat('Ajout.md')) === `${before.trimEnd()}\n- Copied from the PDF viewer\n`);
    assert.equal((await clipboard()).text, 'Copied from the PDF viewer');
  });
  await check('PDF citation copied as HTML only keeps the link and paragraph number', async () => {
    await until('append finished', () => enabled('append'));
    await button('clear');
    await copy('');
    await until('PDF copy prompt', async () => /copy text from/i.test(await status()));
    // Better Belgian Constitutional Court writes twice. The HTML write
    // replaces the plain-text clipboard entry instead of adding a format.
    const url = 'https://fr.const-court.be/152/2026.pdf';
    const html = `"Extrait" (C.C., n° <a href="${url}">152/2026</a>, point B.6)`;
    await run(page, `(async () => {
      await navigator.clipboard.writeText('Extrait');
      const blob = new Blob([${JSON.stringify(html)}], { type: 'text/html' });
      await navigator.clipboard.write([new ClipboardItem({ 'text/html': blob })]);
    })()`);
    const saved = await clipboard();
    assert.equal(saved.text, '');
    assert.match(saved.html, /point B\.6/);
    await until('clipboard detected before ticking', async () => /Tick where to append the text on the clipboard/.test(await status()));
    assert.equal(await enabled('append'), false);
    await click('Ajout');
    assert.equal(await enabled('append'), true);
    assert.equal(await enabled('suggest'), false);
    const before = await cat('Ajout.md');
    await button('append');
    const expected = `${before}- "Extrait" (C.C., n° [152/2026](${url}), point B.6)\n`;
    await until('linked citation in note', async () => (await cat('Ajout.md')) === expected);
    assert.deepEqual(await clipboard(), saved);
  });
} catch (e) {
  failed = true;
  console.log(e);
} finally {
  chrome.kill();
  server.close();
  await new Promise((r) => { if (chrome.exitCode !== null || chrome.signalCode) r(); else chrome.once('exit', r); });
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(failed ? 1 : 0);
