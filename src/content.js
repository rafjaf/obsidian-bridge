// Injected by the side bar into the page it was opened on. Tells the side bar
// whether text is selected, and goes quiet once no side bar is listening.
(() => {
  if (globalThis.obsidianBridge) { globalThis.obsidianBridge.start(); return; }

  let active = false;
  let timer;
  let last;

  function selectedText() {
    const el = document.activeElement;
    if (el && typeof el.selectionStart === 'number' && el.type !== 'password' && el.selectionEnd > el.selectionStart) {
      return el.value.slice(el.selectionStart, el.selectionEnd);
    }
    return String(document.getSelection() || '');
  }

  function report() {
    const text = selectedText().trim();
    const state = `${text.length}:${text.slice(0, 200)}`;
    if (!active || state === last) return;
    last = state;
    const message = { type: 'selection', length: text.length, preview: text.slice(0, 200) };
    if (window === top && document.contentType === 'application/pdf') message.pdf = true;
    // Rejects when the side bar is closed, throws when the extension was reloaded.
    try { chrome.runtime.sendMessage(message).catch(stop); } catch { stop(); }
  }

  function onChange() {
    clearTimeout(timer);
    timer = setTimeout(report, 80);
  }

  const events = ['selectionchange', 'select', 'mouseup', 'keyup'];

  function stop() {
    active = false;
    for (const e of events) document.removeEventListener(e, onChange, true);
  }

  function start() {
    active = true;
    last = undefined;
    for (const e of events) document.addEventListener(e, onChange, true);
    report();
  }

  globalThis.obsidianBridge = { start, selectedText };
  start();
})();
