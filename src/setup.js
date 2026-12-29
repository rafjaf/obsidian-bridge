import { icon } from './lib/icons.js';
import * as store from './lib/store.js';

const $ = (id) => document.getElementById(id);
const RW = { mode: 'readwrite' };
let folder;
let vaultNote = ''; // remark on the vault just picked
const supported = 'showDirectoryPicker' in window; // Brave hides it behind a flag

function state(el, ok, text) {
  el.className = `state${ok ? ' ok' : ''}`;
  el.replaceChildren(icon(ok ? 'check' : 'info'), text);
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
  state($('vault-state'), vault && !vaultNote, vaultNote || (vault ? `Notes open in the vault “${vault}”.` : 'Vault not set yet.'));
}

function on(id, event, fn) {
  $(id).addEventListener(event, async () => {
    $('error').textContent = '';
    vaultNote = '';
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
  if (!vault && await isVault(dir)) await chrome.storage.local.set({ vault: dir.name, base: '' });
});

on('grant', 'click', async () => {
  if ((await folder.requestPermission(RW)) !== 'granted') throw new Error('Chrome did not grant access to this folder.');
  await store.notify();
});

on('locate', 'click', async () => {
  const dir = await showDirectoryPicker({ id: 'vault', mode: 'read' });
  if (!(await isVault(dir))) throw new Error(`“${dir.name}” is not the main folder of an Obsidian vault.`);
  const path = await dir.resolve(folder);
  // The browser cannot see that a folder is reachable through a symbolic link
  // in the vault: assume a link with the same name in the main folder.
  if (!path) {
    vaultNote = `“${folder.name}” is stored outside “${dir.name}”. If the vault contains a link to it, check that the path below is where the link appears in Obsidian.`;
  }
  await chrome.storage.local.set({ vault: dir.name, base: path ? path.join('/') : folder.name });
});

const saveFields = () => chrome.storage.local.set({
  vault: $('vault').value.trim(),
  base: $('base').value.trim().replace(/^\/+|\/+$/g, ''),
});
on('vault', 'change', saveFields);
on('base', 'change', saveFields);

on('flags', 'click', () => chrome.tabs.create({ url: 'chrome://flags/#file-system-access-api' }));
on('shortcuts', 'click', () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }));

const { shortcut } = (await chrome.commands.getAll()).find((c) => c.name === '_execute_action') || {};
$('shortcut').textContent = shortcut
  ? `Press ${shortcut} or click the toolbar icon to open the side bar on the current tab.`
  : 'No shortcut is set, probably because another extension already uses it. You can still click the toolbar icon.';
await show();
