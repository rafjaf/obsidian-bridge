// The manifest declares no default panel: the side bar exists only for the
// tabs in which it was opened, and Chrome hides it in all others.
chrome.action.onClicked.addListener((tab) => {
  // Do not await: open() must run within the user's click or key press.
  chrome.sidePanel.setOptions({ tabId: tab.id, path: `src/panel.html?tab=${tab.id}`, enabled: true });
  chrome.sidePanel.open({ tabId: tab.id });
});

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason === 'install') chrome.runtime.openOptionsPage();
});

chrome.tabs.onRemoved.addListener((tabId) => chrome.storage.session.remove(`panel:${tabId}`));
