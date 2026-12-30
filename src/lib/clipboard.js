// Clipboard access from the side bar. execCommand is used on purpose: unlike
// navigator.clipboard, it works even when the side bar does not have focus.

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

function exec(command, listener) {
  const once = (e) => { e.preventDefault(); e.stopImmediatePropagation(); listener(e.clipboardData); };
  document.addEventListener(command, once, true);
  try {
    document.execCommand(command);
  } finally {
    document.removeEventListener(command, once, true);
  }
}

// Reading must not move focus or disturb the search box selection. During
// clipboard monitoring, fetch HTML only if plain text is missing.
export function readClipboard({ preferText = false } = {}) {
  const content = { text: '', html: '' };
  exec('paste', (d) => {
    content.text = d.getData('text/plain');
    if (!preferText || !content.text.trim()) content.html = d.getData('text/html');
  });
  return content;
}

export function writeClipboard({ text, html }) {
  const area = document.createElement('textarea');
  area.value = ' ';
  area.style.cssText = 'position:fixed;top:0;opacity:0;pointer-events:none';
  const focused = document.activeElement;
  document.body.append(area);
  area.select();
  try {
    exec('copy', (d) => {
      d.setData('text/plain', text);
      if (html) d.setData('text/html', html);
    });
  } finally {
    area.remove();
    focused?.focus?.({ preventScroll: true });
  }
}

/**
 * Run `copy` and return what ends up on the clipboard, including changes made
 * by other extensions. A marker is put on the clipboard first, so that old
 * content can never be mistaken for the copied text. Returns null, with the
 * clipboard restored, if nothing was copied.
 */
export async function captureCopy(copy) {
  const previous = readClipboard();
  const marker = `obsidian-bridge:${crypto.randomUUID()}`;
  writeClipboard({ text: marker });
  let captured = null;
  try {
    await copy();
    for (let i = 0; i < 30 && !captured; i++) {
      const now = readClipboard();
      if (now.text !== marker && (now.text || now.html)) captured = now;
      else await sleep(50);
    }
    if (captured) {
      // Another extension may still replace the copied text a moment later.
      await sleep(120);
      const now = readClipboard();
      if (now.text || now.html) captured = now;
    }
  } finally {
    if (!captured) writeClipboard(previous);
  }
  return captured;
}
