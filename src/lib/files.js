// Access to the md files of the Selected Folder.
import { applyInsertions, keyHeadings, parse, planInsertion, removeInsertions } from './markdown.js';
import { analyse } from './rank.js';
import * as store from './store.js';

const MAX_UNDO = 30;
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export class BridgeError extends Error {}

const isNote = (name) => /\.md$/i.test(name) && !/\.excalidraw\.md$/i.test(name) && !name.startsWith('.');

async function read(handle, path) {
  const file = await handle.getFile();
  let text;
  try {
    text = decoder.decode(await file.arrayBuffer());
  } catch (e) {
    if (e instanceof TypeError) throw new BridgeError(`“${path}” is not a UTF-8 text file.`);
    throw e;
  }
  return { text, mtime: file.lastModified, size: file.size };
}

async function write(handle, path, text, expected) {
  const now = await handle.getFile();
  if (now.lastModified !== expected.mtime || now.size !== expected.size) {
    throw new BridgeError(`“${path}” was being modified at the same time. Please try again.`);
  }
  // Chrome writes to a temporary copy and swaps it in on close(), so the note
  // is never left half-written.
  const stream = await handle.createWritable({ keepExistingData: true });
  try {
    const data = new TextEncoder().encode(text);
    await stream.write({ type: 'write', position: 0, data });
    await stream.truncate(data.length);
    await stream.close();
  } catch (e) {
    await stream.abort().catch(() => {});
    throw e;
  }
}

async function listNotes(dir, prefix, out) {
  const subdirs = [];
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind === 'directory') {
      if (!name.startsWith('.')) subdirs.push(listNotes(handle, `${prefix}${name}/`, out));
    } else if (isNote(name)) {
      out.push({ path: prefix + name, handle });
    }
  }
  await Promise.all(subdirs);
  return out;
}

/**
 * Update the index: Map of path to { mtime, size, headings }. Only new or
 * modified files are read. Returns the same Map if nothing changed.
 */
export async function scan(root, index) {
  const notes = await listNotes(root, '', []);
  const next = new Map();
  let changed = notes.length !== index.size;
  const queue = notes.values();
  await Promise.all(Array.from({ length: 16 }, async () => {
    for (const { path, handle } of queue) {
      try {
        const file = await handle.getFile();
        const old = index.get(path);
        if (old && old.mtime === file.lastModified && old.size === file.size) { next.set(path, old); continue; }
        changed = true;
        const headings = parse(await file.text()).headings.map(({ level, title }) => ({ level, title }));
        next.set(path, { mtime: file.lastModified, size: file.size, headings: keyHeadings(headings) });
      } catch (e) {
        if (e.name === 'NotAllowedError') throw e;
        changed = true; // Deleted or replaced meanwhile: the next scan will tell.
      }
    }
  }));
  return changed ? next : index;
}

const analysed = new WeakMap(); // index entry -> items; a modified note gets a new entry
/** Titles and text of all notes, prepared for ranking. Only changes are read again. */
export async function analyseAll(root, index) {
  const all = [];
  for (const [path, entry] of index) {
    if (!analysed.has(entry)) {
      try {
        analysed.set(entry, analyse(path, await (await (await fileAt(root, path)).getFile()).text()));
      } catch (e) {
        if (e instanceof BridgeError) continue; // deleted a moment ago
        throw e;
      }
    }
    all.push(...analysed.get(entry));
  }
  return all;
}

async function fileAt(root, path) {
  const parts = path.split('/');
  const name = parts.pop();
  try {
    let dir = root;
    for (const p of parts) dir = await dir.getDirectoryHandle(p);
    return await dir.getFileHandle(name);
  } catch (e) {
    if (e.name === 'NotFoundError' || e.name === 'TypeMismatchError') throw new BridgeError(`“${path}” no longer exists.`);
    throw e;
  }
}

/** Current headings of a note, with their keys and lines. */
export async function headingsOf(root, path) {
  const { text } = await read(await fileAt(root, path), path);
  return keyHeadings(parse(text).headings);
}

/** Write all files, or none: on failure, those already written are restored. */
async function writeAll(changes) {
  const done = [];
  try {
    for (const c of changes) {
      await write(c.handle, c.path, c.after, c);
      done.push(c);
    }
  } catch (e) {
    for (const c of done) {
      const now = await read(c.handle, c.path).catch(() => null);
      if (now?.text === c.after) await write(c.handle, c.path, c.text, now).catch(() => {});
    }
    throw e;
  }
}

const exclusive = (fn) => navigator.locks.request('obsidian-bridge-write', fn);

/** targets: [{ path, heading }], heading being '' for the note itself. */
export const append = (root, targets, render) => exclusive(async () => {
  const byPath = Map.groupBy(targets, (t) => t.path);
  const changes = [];
  for (const [path, items] of byPath) {
    const handle = await fileAt(root, path);
    const file = await read(handle, path);
    const plans = items.map(({ heading }) => {
      const plan = planInsertion(file.text, heading, render);
      if (!plan) throw new BridgeError(`A selected heading no longer exists in “${path}”. Nothing was appended.`);
      return plan;
    });
    const { text: after, done } = applyInsertions(file.text, plans);
    changes.push({ path, handle, ...file, after, done });
  }
  await writeAll(changes);
  const history = (await store.get('undo')) || [];
  history.push({ count: targets.length, files: changes.map(({ path, done }) => ({ path, done })) });
  await store.set('undo', history.slice(-MAX_UNDO));
});

/** Undo the last append. Returns the number of items it had been added to. */
export const undo = (root) => exclusive(async () => {
  const history = (await store.get('undo')) || [];
  const op = history.pop();
  if (!op) throw new BridgeError('Nothing to undo.');
  const changes = [];
  try {
    for (const { path, done } of op.files) {
      const handle = await fileAt(root, path);
      const file = await read(handle, path);
      const after = removeInsertions(file.text, done);
      if (after === null) throw new BridgeError(`Cannot undo: the appended text was edited in “${path}”.`);
      changes.push({ path, handle, ...file, after });
    }
  } catch (e) {
    // This one can never be undone: let the user reach the earlier ones.
    if (e instanceof BridgeError) await store.set('undo', history);
    throw e;
  }
  await writeAll(changes);
  await store.set('undo', history);
  return op.count;
});

export const undoCount = async () => ((await store.get('undo')) || []).length;
