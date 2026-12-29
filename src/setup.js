import { icon } from './lib/icons.js';
import { chat, getAiSettings } from './lib/ai.js';
import * as store from './lib/store.js';

const $ = (id) => document.getElementById(id);
const RW = { mode: 'readwrite' };
let folder;
const supported = 'showDirectoryPicker' in window; // Brave hides it behind a flag

function state(el, ok, text) {
  el.className = `state${ok ? ' ok' : ''}`;
  el.replaceChildren(icon(ok ? 'check' : 'info'), text);
}

const AI_FIELDS = ['aiUrl', 'aiModel', 'aiKey'];

async function showAi() {
  const saved = await chrome.storage.local.get(AI_FIELDS);
  for (const f of AI_FIELDS) $(f).value = saved[f] ?? '';
  const ready = await getAiSettings();
  state($('ai-state'), ready, ready ? `Suggestions use the model “${ready.aiModel}”.`
    : 'No AI set up: suggestions are based on words alone. Enter a model name, and a server address or an API key.');
  $('test').disabled = !ready;
}

async function show() {
  $('unsupported').hidden = supported;
  $('choose').disabled = !supported;
  if (!supported) { state($('folder-state'), false, 'No folder can be selected yet.'); return; }
  folder = await store.get('folder');
  const granted = folder && (await folder.queryPermission(RW)) === 'granted';
  const { vault = '', base = '' } = await chrome.storage.local.get(['vault', 'base']);
  state($('folder-state'), granted, !folder ? 'No folder selected yet.'
    : granted ? `“${folder.name}” is connected.` : `“${folder.name}” must be reconnected: Chrome needs your permission again.`);
  $('grant').hidden = !folder || granted;
  $('choose').textContent = folder ? 'Choose another folder' : 'Choose folder';
  $('choose').className = `btn ${folder ? 'tonal' : 'filled'}`;
  $('vault-section').hidden = !folder;
  $('vault').value = vault;
  $('base').value = base;
  state($('vault-state'), vault, vault ? `Notes open in the vault “${vault}”.` : 'Enter the name of your vault to open items in Obsidian.');
}

function on(id, event, fn) {
  $(id).addEventListener(event, async () => {
    $('error').textContent = '';
    try {
      await fn();
    } catch (e) {
      if (e.name !== 'AbortError') $('error').textContent = e.message; // AbortError: picker cancelled
    }
    await show();
  });
}

const isVault = (dir) => dir.getDirectoryHandle('.obsidian').then(() => true, () => false);

on('choose', 'click', async () => {
  const dir = await showDirectoryPicker({ id: 'folder', ...RW });
  if ((await dir.requestPermission(RW)) !== 'granted') throw new Error('Chrome did not grant access to this folder.');
  await store.setFolder(dir);
  const { vault } = await chrome.storage.local.get('vault');
  // The browser does not reveal where the folder is: unless it is a vault
  // itself, assume it is in the main folder of one.
  if (!vault) await chrome.storage.local.set(await isVault(dir) ? { vault: dir.name, base: '' } : { base: dir.name });
});

on('grant', 'click', async () => {
  if ((await folder.requestPermission(RW)) !== 'granted') throw new Error('Chrome did not grant access to this folder.');
  await store.notify();
});

const saveFields = () => chrome.storage.local.set({
  vault: $('vault').value.trim(),
  base: $('base').value.trim().replace(/^\/+|\/+$/g, ''),
});
on('vault', 'change', saveFields);
on('base', 'change', saveFields);

on('flags', 'click', () => chrome.tabs.create({ url: 'chrome://flags/#file-system-access-api' }));
on('shortcuts', 'click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));

for (const f of AI_FIELDS) {
  $(f).addEventListener('change', async () => {
    await chrome.storage.local.set({ [f]: $(f).value.trim() });
    await showAi();
  });
}
$('test').addEventListener('click', async () => {
  $('test').disabled = true;
  state($('ai-state'), false, 'Waiting for an answer…');
  try {
    const settings = await getAiSettings();
    await chat(settings, [{ role: 'user', content: 'Answer with the word OK.' }], AbortSignal.timeout(60000));
    state($('ai-state'), true, `The model “${settings.aiModel}” answers.`);
  } catch (e) {
    state($('ai-state'), false, e.message);
  }
  $('test').disabled = false;
});

const { shortcut } = (await chrome.commands.getAll()).find((c) => c.name === '_execute_action') || {};
$('shortcut').textContent = shortcut
  ? `Press ${shortcut} or click the toolbar icon to open the side bar on the current tab.`
  : 'No shortcut is set, probably because another extension already uses it. You can still click the toolbar icon.';
await show();
await showAi();
