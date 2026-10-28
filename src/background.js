// Keyboard shortcut: inject the filler into the active tab.
// activeTab grants access to the tab only at the moment the shortcut is pressed.
chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'fill-form') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || tab.id == null) return;
  try {
    await chrome.scripting.executeScript({
      target: { tabId: tab.id, allFrames: true },
      files: ['src/core.js', 'src/fill.js'],
    });
  } catch (err) {
    // Browser pages (chrome://, the web store) refuse scripts; nothing to fill there.
    console.warn('就活オートフィル: このページには入力できません', err);
  }
});
