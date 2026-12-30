import { icon, placeIcons } from './lib/icons.js';
import { ancestors, buildTree, visibleRows } from './lib/tree.js';
import { renderBullet, toMarkdownBlocks } from './lib/excerpt.js';
import { captureCopy, readClipboard } from './lib/clipboard.js';
import { headingPath, obsidianUri } from './lib/obsidian.js';
import { chat, getAiSettings } from './lib/ai.js';
import { suggest } from './lib/suggest.js';
import { plainTitle } from './lib/markdown.js';
import * as files from './lib/files.js';
import * as store from './lib/store.js';

const $ = (id) => document.getElementById(id);
const tabId = Number(new URLSearchParams(location.search).get('tab'));
const sessionKey = `panel:${tabId}`;

let root = null; // handle of the Selected Folder
let access = 'none'; // 'none' (no folder), 'prompt' (to be granted again) or 'granted'
let index = new Map();
let tree = buildTree(index);
let loaded = false;
let checked = new Set();
let expanded = new Set();
let searchExpanded = new Set();
let selection = null; // { frameId, length, preview }
let hasClipboardText = false;
let pageProblem = '';
let undoable = 0;
let busy = false;
let guess = null; // AbortController of the running search for suggestions
let current = null; // key of the row reachable with Tab
let view = { rows: [], total: 0, best: null };

// ---------------------------------------------------------------- rendering

function updateHeader() {
  const n = checked.size;
  const hasText = Boolean(selection) || hasClipboardText;
  $('append').disabled = busy || access !== 'granted' || !hasText || !n;
  $('undo').disabled = busy || access !== 'granted' || !undoable;
  $('clear').disabled = busy || !n;
  $('suggest').disabled = busy || access !== 'granted' || !selection || !index.size;
  $('suggest').classList.toggle('working', Boolean(guess));
  $('suggest').title = !selection ? 'Select some text on the page first'
    : guess ? 'Stop searching' : 'Suggest where to append the selected text';
  $('count').hidden = !n;
  $('count').textContent = n;
  $('search-clear').hidden = !$('search').value;

  let text;
  if (guess) text = 'Looking for the right place…';
  else if (!hasText) text = pageProblem || 'Select text on the page or copy it to the clipboard.';
  else if (!selection) text = n ? 'Append will use the text on the clipboard.' : 'Tick where to append the text on the clipboard.';
  else if (!n) text = `Tick where to append “${selection.preview}”`;
  else text = `“${selection.preview}”`;
  $('append').title = !hasText ? text : !n ? 'Tick at least one item first'
    : `Append the ${selection ? 'selected' : 'clipboard'} text to ${plural(n)}`;
  const ready = Boolean(hasText && n && !guess);
  $('status').classList.toggle('ready', ready);
  const span = document.createElement('span');
  span.textContent = text;
  $('status').replaceChildren(icon(hasText ? 'text' : 'info'), span);
}

const plural = (n) => `${n} item${n === 1 ? '' : 's'}`;

function highlighted(title, marks) {
  const out = [];
  let run = '';
  let on = false;
  const flush = () => {
    if (!run) return;
    if (on) { const m = document.createElement('mark'); m.textContent = run; out.push(m); } else out.push(run);
    run = '';
  };
  let i = 0;
  for (const ch of title) {
    const hit = Boolean(marks?.has(i));
    if (hit !== on) { flush(); on = hit; }
    run += ch;
    i += ch.length;
  }
  flush();
  return out;
}

function rowElement({ node, depth, open, marks, context }, holdsChecked) {
  const row = document.createElement('div');
  row.className = `row ${node.kind}`;
  row.dataset.key = node.key;
  row.setAttribute('role', 'treeitem');
  row.setAttribute('aria-level', depth + 1);
  row.style.setProperty('--depth', depth);
  row.tabIndex = node.key === current ? 0 : -1;
  if (context) row.classList.add('context');

  const chevron = document.createElement(node.children.length ? 'button' : 'span');
  chevron.className = 'chevron';
  if (node.children.length) {
    row.setAttribute('aria-expanded', open);
    chevron.tabIndex = -1;
    chevron.setAttribute('aria-label', open ? 'Collapse' : 'Expand');
    chevron.append(icon('chevron'));
  }
  row.append(chevron);

  if (node.kind !== 'folder') {
    const isChecked = checked.has(node.key);
    row.classList.toggle('checked', isChecked);
    row.setAttribute('aria-checked', isChecked);
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.className = 'check';
    box.checked = isChecked;
    box.tabIndex = -1;
    box.setAttribute('aria-label', `Append to ${node.title}`);
    row.append(box);
  }
  if (node.kind === 'heading') {
    const level = document.createElement('span');
    level.className = 'level';
    level.textContent = `H${node.level}`;
    row.append(level);
  } else {
    const kind = document.createElement('span');
    kind.className = 'kind';
    kind.append(icon(node.kind));
    row.append(kind);
  }
  const title = document.createElement('span');
  title.className = 'title';
  title.append(...highlighted(node.title, marks));
  title.title = node.kind === 'heading' ? node.title : node.path;
  row.append(title);

  if (!open && holdsChecked.has(node)) {
    const dot = document.createElement('span');
    dot.className = 'inside';
    dot.title = 'Contains ticked items';
    row.append(dot);
  }
  if (node.kind !== 'folder') {
    const link = document.createElement('button');
    link.className = 'icon-btn open';
    link.tabIndex = -1;
    link.title = 'Open in Obsidian';
    link.setAttribute('aria-label', `Open ${node.title} in Obsidian`);
    link.append(icon('open'));
    row.append(link);
  }
  return row;
}

function render() {
  updateHeader();
  const connected = access === 'granted';
  $('connect').hidden = connected || !loaded;
  if (!connected) {
    $('expand-all').disabled = $('collapse-all').disabled = true;
    $('connect-title').textContent = root ? 'Reconnect your folder' : 'Choose your folder';
    $('connect-text').textContent = root
      ? `Chrome needs your permission again to use “${root.name}”.`
      : 'Select the folder that contains the notes you want to append text to.';
    $('connect-button').textContent = root ? 'Reconnect' : 'Get started';
    $('tree').replaceChildren();
    $('message').hidden = true;
    return;
  }
  const query = $('search').value;
  view = visibleRows(tree, expanded, query, searchExpanded);
  const openKeys = query.trim() ? searchExpanded : expanded;
  $('expand-all').disabled = !view.rows.some(({ node }) => node.children.length && !openKeys.has(node.key));
  $('collapse-all').disabled = !view.rows.some(({ node }) => node.children.length && openKeys.has(node.key));
  if (!view.rows.some((r) => r.node.key === current)) current = view.rows[0]?.node.key ?? null;
  const holdsChecked = new Set([...checked].flatMap((k) => (tree.nodes.has(k) ? ancestors(tree.nodes.get(k)) : [])));
  const hadFocus = document.activeElement?.closest?.('.row');
  $('tree').replaceChildren(...view.rows.map((r) => rowElement(r, holdsChecked)));
  if (hadFocus) rowOf(current)?.focus({ preventScroll: true });

  let message = '';
  if (!view.rows.length) {
    if (query.trim()) message = 'No note or heading matches your search.';
    else message = index.size || !loaded ? '' : 'There are no md files in this folder.';
  } else if (query.trim() && view.total > 300) message = `Showing the best 300 of ${view.total} matches.`;
  $('message').textContent = message;
  $('message').hidden = !message;
}

const rowOf = (key) => [...$('tree').children].find((el) => el.dataset.key === key);

let snackTimer;
function snack(text, isError = false, ms = isError ? 8000 : 3500) {
  $('snackbar').textContent = text;
  $('snackbar').className = isError ? 'show error' : 'show';
  clearTimeout(snackTimer);
  snackTimer = setTimeout(() => { $('snackbar').className = isError ? 'error' : ''; }, ms);
}

// -------------------------------------------------------------------- state

function save() {
  chrome.storage.session.set({ [sessionKey]: { checked: [...checked], expanded: [...expanded] } });
}

function toggleCheck(key) {
  stopGuess();
  if (!checked.delete(key)) checked.add(key);
  save();
  render();
}

function toggleOpen(key, open) {
  const set = $('search').value.trim() ? searchExpanded : expanded;
  if (open ?? !set.has(key)) set.add(key); else set.delete(key);
  save();
  render();
}

function setAllOpen(open) {
  if (searchTimer) searchChanged();
  // Search keeps the paths to matches visible and has its own expansion state.
  const set = $('search').value.trim() ? searchExpanded : expanded;
  set.clear();
  if (open) {
    for (const node of tree.nodes.values()) if (node.children.length) set.add(node.key);
  }
  if (set === expanded) save();
  render();
}

async function connect() {
  root = (await store.get('folder')) || null;
  access = root ? await root.queryPermission({ mode: 'readwrite' }) : 'none';
  checkClipboard();
  undoable = await files.undoCount();
}

let refreshing = null;
let again = false;
/** Bring the tree up to date with the files, which Obsidian may have changed. */
function refresh() {
  if (refreshing) { again = true; return refreshing; }
  refreshing = (async () => {
    do {
      again = false;
      if (access !== 'granted') break;
      try {
        const next = await files.scan(root, index);
        if (next !== index) {
          index = next;
          tree = buildTree(index);
          dropMissing();
          render();
          await store.set('index', index);
        }
      } catch (e) {
        await handleError(e);
      }
    } while (again);
  })().finally(() => { refreshing = null; });
  return refreshing;
}

function dropMissing() {
  const gone = [...checked].filter((k) => !tree.nodes.has(k));
  if (!gone.length) return;
  for (const k of gone) checked.delete(k);
  save();
  snack(`${plural(gone.length)} unticked: renamed or deleted in Obsidian.`, true);
}

async function handleError(e) {
  if (e instanceof files.BridgeError) { snack(e.message, true); return; }
  if (root && (await root.queryPermission({ mode: 'readwrite' })) !== 'granted') {
    access = 'prompt';
    render();
    return;
  }
  console.error(e);
  snack(e.name === 'NotFoundError' ? `The folder “${root?.name}” cannot be found.` : `Error: ${e.message}`, true);
}

let observer = null;
async function watch() {
  observer?.disconnect();
  observer = null;
  if (access !== 'granted' || !('FileSystemObserver' in self)) return;
  let timer;
  const o = new FileSystemObserver(() => { clearTimeout(timer); timer = setTimeout(refresh, 250); });
  try {
    await o.observe(root, { recursive: true });
    observer = o;
  } catch { /* Polling below is enough. */ }
}

let lastPoll = 0;
setInterval(() => {
  // Copy in the PDF viewer leaves the side bar unfocused, so clipboardchange
  // won't arrive. On such pages show when a copy is ready even before a tick.
  if ((checked.size || pageProblem) && !document.hasFocus()) checkClipboard();
  // Without notifications from the system, look for changes every 3 seconds.
  if (document.visibilityState !== 'visible' || Date.now() - lastPoll < (observer ? 20000 : 3000)) return;
  lastPoll = Date.now();
  refresh();
}, 1000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') refresh(); });
window.addEventListener('focus', refresh);

// ----------------------------------------------------------------- the page

async function attach() {
  try {
    await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, files: ['src/content.js'] });
    if (pageProblem !== PDF_PROBLEM) pageProblem = '';
  } catch {
    pageProblem = 'Copy text from this page first. Append uses the clipboard.';
  }
  updateHeader();
}
const PDF_PROBLEM = 'Copy text from the PDF first. Append uses the clipboard.';

// Keep only availability. Append reads the current text at click time.
function checkClipboard() {
  if (busy || selection || access !== 'granted' || document.hidden) return;
  // Some PDF viewers replace their plain-text copy with an HTML-only citation.
  const content = readClipboard({ preferText: true });
  const available = Boolean(content.text.trim() || (content.html && toMarkdownBlocks(content).length));
  if (available === hasClipboardText) return;
  hasClipboardText = available;
  updateHeader();
}

navigator.clipboard.addEventListener('clipboardchange', checkClipboard);
document.addEventListener('pointerenter', checkClipboard);
document.addEventListener('visibilitychange', checkClipboard);
window.addEventListener('focus', checkClipboard);

chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.type !== 'selection' || sender.tab?.id !== tabId) return;
  if (msg.pdf) pageProblem = PDF_PROBLEM;
  if (msg.length || selection?.frameId === sender.frameId) stopGuess(); // the text is no longer the same
  if (msg.length) selection = { frameId: sender.frameId, length: msg.length, preview: msg.preview + (msg.length > 200 ? '…' : '') };
  else if (selection?.frameId === sender.frameId) {
    selection = null;
    checkClipboard();
  }
  updateHeader();
});

chrome.tabs.onUpdated.addListener((id, info) => {
  if (id !== tabId) return;
  if (info.status === 'loading') { stopGuess(); selection = null; pageProblem = ''; checkClipboard(); updateHeader(); }
  if (info.status === 'complete') attach();
});

// ------------------------------------------------------------------ actions

async function act(fn) {
  if (busy) return;
  busy = true;
  updateHeader();
  try {
    await fn();
  } catch (e) {
    await handleError(e);
  } finally {
    busy = false;
    checkClipboard();
    render();
  }
}

async function selectionBlocks(frameId) {
  let pageUrl;
  const copied = await captureCopy(async () => {
    try {
      const [{ result }] = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [frameId] },
        func: () => { document.execCommand('copy'); return document.baseURI; },
      });
      pageUrl = result;
    } catch {
      selection = null;
      throw new files.BridgeError('The page has changed. Please select the text again.');
    }
  });
  if (!copied) {
    throw new files.BridgeError('Nothing was appended: the page, or an extension that changes copied text, did not complete the copy.');
  }
  return toMarkdownBlocks(copied, pageUrl);
}

const append = () => act(async () => {
  stopGuess();
  const blocks = selection ? await selectionBlocks(selection.frameId) : toMarkdownBlocks(readClipboard({ preferText: true }));
  if (!blocks.length) throw new files.BridgeError('The copied text is empty. Nothing was appended.');
  const targets = [...checked].map((k) => tree.nodes.get(k)).filter(Boolean).map(({ path, heading }) => ({ path, heading }));
  try {
    await files.append(root, targets, (bullet, eol) => renderBullet(blocks, bullet, eol));
  } finally {
    refresh();
  }
  undoable = await files.undoCount();
  store.notify();
  snack(`Appended to ${plural(targets.length)}.`);
});

const undo = () => act(async () => {
  try {
    const n = await files.undo(root);
    snack(`Removed from ${plural(n)}.`);
  } finally {
    undoable = await files.undoCount();
    store.notify();
    refresh();
  }
});

function stopGuess() {
  guess?.abort();
  guess = null;
  updateHeader();
}

/** Tick the items where the selected text seems to belong. */
async function suggestItems() {
  const run = new AbortController();
  guess = run;
  updateHeader();
  try {
    const [{ result: text }] = await chrome.scripting.executeScript({
      target: { tabId, frameIds: [selection.frameId] },
      func: () => globalThis.obsidianBridge.selectedText().trim().slice(0, 30000),
    });
    const { title = '' } = await chrome.tabs.get(tabId);
    await refresh();
    const settings = await getAiSettings();
    const ask = settings && ((messages) => chat(settings, messages, AbortSignal.any([run.signal, AbortSignal.timeout(90000)])));
    const { items, reason, source, error } = await suggest(await files.analyseAll(root, index), { text, title }, ask);
    if (guess !== run) return;
    guess = null;
    const nodes = items.map((i) => tree.nodes.get(`n:${i.path}${i.heading}`)).filter(Boolean);
    if (nodes.length) showSuggestions(nodes);
    const note = source === 'ai' ? reason : error || 'This is a guess based on words alone: no AI is set up in the settings.';
    const what = nodes.length ? `Ticked ${nodes.map((n) => `“${n.title}”`).join(', ')}.` : 'No suitable item found.';
    snack(`${what} ${error ? `${note} This is a guess based on words alone.` : note}`.trim(), Boolean(error), 9000);
  } catch (e) {
    if (guess !== run) return; // stopped on purpose
    guess = null;
    await handleError(e);
  } finally {
    updateHeader();
  }
}

function showSuggestions(nodes) {
  checked = new Set(nodes.map((n) => n.key));
  for (const n of nodes) for (const a of ancestors(n)) expanded.add(a.key);
  save();
  $('search').value = '';
  searchChanged();
  rowOf(nodes[0].key)?.scrollIntoView({ block: 'center' });
}

async function openInObsidian(node) {
  const { vault, base = '' } = await chrome.storage.local.get(['vault', 'base']);
  if (!vault) {
    snack('First tell Obsidian Bridge which vault this folder belongs to.', true);
    chrome.runtime.openOptionsPage();
    return;
  }
  let titles = [];
  if (node.kind === 'heading') {
    const headings = await files.headingsOf(root, node.path);
    const target = headings.findIndex((h) => h.key === node.key.slice(`n:${node.path}`.length));
    if (target < 0) throw new files.BridgeError(`“${node.title}” no longer exists in “${node.path}”.`);
    const found = headingPath(headings, target);
    titles = found.titles;
    if (found.at !== target) {
      snack(found.at < 0 ? `Obsidian cannot open “${node.title}” directly: the note opens at the top.`
        : `Several headings are called “${node.title}”: Obsidian opens the nearest one it can reach, “${plainTitle(headings[found.at].title)}”.`, false, 7000);
    }
  }
  // The page stays where it is: Chrome hands the address over to Obsidian.
  await chrome.tabs.update(tabId, { url: obsidianUri({ vault, base }, node.path, titles) });
}

$('append').addEventListener('click', append);
$('undo').addEventListener('click', undo);
$('suggest').addEventListener('click', () => (guess ? stopGuess() : suggestItems()));
$('expand-all').addEventListener('click', () => setAllOpen(true));
$('collapse-all').addEventListener('click', () => setAllOpen(false));
$('clear').addEventListener('click', () => { stopGuess(); checked.clear(); save(); render(); });
$('settings').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('connect-button').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('main').addEventListener('scroll', () => document.querySelector('header').classList.toggle('raised', $('main').scrollTop > 0));

let searchTimer = null;
function searchChanged() {
  clearTimeout(searchTimer);
  searchTimer = null;
  searchExpanded.clear();
  current = null;
  render();
  $('main').scrollTop = 0;
}
$('search').addEventListener('input', () => {
  $('search-clear').hidden = !$('search').value;
  clearTimeout(searchTimer);
  searchTimer = setTimeout(searchChanged, 90);
});
function emptySearch() {
  $('search').value = '';
  searchChanged();
  $('search').focus();
}
$('search-clear').addEventListener('click', emptySearch);
$('search').addEventListener('keydown', (e) => {
  if (e.isComposing) return;
  if (e.key === 'Escape' && $('search').value) { e.preventDefault(); emptySearch(); }
  if (e.key === 'ArrowDown' || e.key === 'Enter') {
    e.preventDefault();
    if (searchTimer) searchChanged();
    const key = $('search').value.trim() ? view.best : view.rows[0]?.node.key;
    if (key) focusRow(key);
  }
});

function focusRow(key) {
  const old = rowOf(current);
  if (old) old.tabIndex = -1;
  current = key;
  const row = rowOf(key);
  if (!row) return;
  row.tabIndex = 0;
  row.focus();
  row.scrollIntoView({ block: 'nearest' });
}

$('tree').addEventListener('click', (e) => {
  const row = e.target.closest('.row');
  const node = row && tree.nodes.get(row.dataset.key);
  if (!node) return;
  current = node.key;
  if (e.target.closest('.open')) openInObsidian(node).catch(handleError);
  else if (node.kind === 'folder' || e.target.closest('button.chevron')) toggleRow(node.key);
  else toggleCheck(node.key);
});

function toggleRow(key) {
  const row = view.rows.find((r) => r.node.key === key);
  if ($('search').value.trim()) toggleOpen(key);
  else toggleOpen(key, !row.open);
}

$('tree').addEventListener('keydown', (e) => {
  const i = view.rows.findIndex((r) => r.node.key === current);
  if (i < 0 || e.metaKey || e.ctrlKey || e.altKey) return;
  const { node, open } = view.rows[i];
  const go = (n) => { if (view.rows[n]) focusRow(view.rows[n].node.key); };
  switch (e.key) {
    case 'ArrowDown': go(i + 1); break;
    case 'ArrowUp': if (i) go(i - 1); else $('search').focus(); break;
    case 'Home': go(0); break;
    case 'End': go(view.rows.length - 1); break;
    case 'ArrowRight':
      if (node.children.length && !open) toggleRow(node.key);
      else if (open) go(i + 1);
      break;
    case 'ArrowLeft':
      if (open && !$('search').value.trim()) toggleRow(node.key);
      else if (node.parent.key) focusRow(node.parent.key);
      break;
    case ' ':
    case 'Enter':
      if (node.kind === 'folder') toggleRow(node.key); else toggleCheck(node.key);
      break;
    default: return;
  }
  e.preventDefault();
});

// The setup page, or the side bar of another tab, changed something.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local' || !changes.revision) return;
  const [oldRoot, oldAccess] = [root, access];
  await connect();
  const same = oldRoot && root && (await oldRoot.isSameEntry(root));
  if (!same) {
    index = new Map();
    tree = buildTree(index);
    checked.clear();
    expanded.clear();
    save();
  }
  render();
  if (!same || oldAccess !== access) await watch();
  refresh();
});

// -------------------------------------------------------------------- start

placeIcons();
render();
attach();
const session = (await chrome.storage.session.get(sessionKey))[sessionKey];
checked = new Set(session?.checked);
expanded = new Set(session?.expanded);
await connect();
index = (await store.get('index')) || index;
tree = buildTree(index);
loaded = true;
if (access === 'granted' && index.size) dropMissing();
render();
await refresh();
render();
watch();
