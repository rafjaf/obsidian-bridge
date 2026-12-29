// The manifest declares no default panel: the side bar exists only for the
// tabs in which it was opened, and Chrome hides it in all others.
chrome.action.onClicked.addListener(async (tab) => {
  const path = `src/panel.html?tab=${tab.id}`;
  // open() must run within the user's click or key press, so there is no time
  // to wait for the answer: open first (no effect if open), then close if the
  // side bar turns out to have been open already.
  const before = chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL'], documentUrls: [chrome.runtime.getURL(path)] });
  chrome.sidePanel.setOptions({ tabId: tab.id, path, enabled: true });
  const opened = chrome.sidePanel.open({ tabId: tab.id });
  if ((await before).length) {
    await opened;
    await chrome.sidePanel.close({ tabId: tab.id });
  }
});

// The settings contain an API key: keep them away from scripts running in pages.
chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.runtime.openOptionsPage();
});

chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove(`panel:${tabId}`));
