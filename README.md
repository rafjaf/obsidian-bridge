# Obsidian Bridge

Chrome extension that appends the text selected on a web page to one or more notes, or headings, of an Obsidian vault.

## Install

In Brave, first set `brave://flags/#file-system-access-api` to **Enabled** and relaunch: Brave turns off access to folders by default.

1. Open `chrome://extensions`, turn on **Developer mode**, click **Load unpacked** and choose this folder.
2. In the settings page that opens, choose the **Selected Folder**. If Chrome offers **Allow on every visit**, accept it; otherwise the folder has to be reconnected now and then.
3. If the Selected Folder is not the vault itself, enter the name of the vault and the folder's path in it, as shown in Obsidian. This is used only for the links that open items in Obsidian: the extension has access to the Selected Folder, not to the vault.

## Use

- Click the toolbar icon or press <kbd>⌘J</kbd> (<kbd>Ctrl+J</kbd> on Windows and Linux). Do it again to hide the side bar. It belongs to the current tab only.
- Select text on the page, tick one or more items, click **Append**.
- **Undo** removes the last append, even if the notes were edited elsewhere since (up to 30 steps). **Clear** unticks everything.
- Search ignores accents, accepts missing letters, and also matches parent titles: `cass moyen` finds *Moyen nouveau* in *Cassation.md*. <kbd>↓</kbd> or <kbd>Enter</kbd> goes to the best match, <kbd>Space</kbd> ticks it.

## How text is added

- As one bullet item, without blank lines around it, at the end of the item's own text and **before its first sub-heading**. For a note: before its first heading, after the properties.
- Successive paragraphs and lines are joined into one paragraph.
- Links, bold, italics, lists, tables and quotes become Markdown. Headings become bold text, so the structure of the note does not change. Images are left out.
- The text goes through the clipboard first, so changes made by other extensions are kept. If the copy does not complete, nothing is written and the clipboard is restored.

## Limits

- Extensions that modify copied text must do so with `event.clipboardData.setData()`. `navigator.clipboard.write()` is refused by Chrome while the side bar has focus; Obsidian Bridge then reports an error. `extras/BetterJuportal-synchronous-copy.patch` makes that change in BetterJuportal (`git apply <file>`).
- Chrome does not let extensions read its PDF viewer, the Chrome Web Store or `chrome://` pages.
- If two headings with the same title have the same parent, Obsidian opens the first one. Appending does tell them apart.
- `.excalidraw.md` files and hidden folders are ignored.

## Development

There is no build step and there are no dependencies.

```sh
node --test tests/lib.test.mjs
CHROME="/path/to/Google Chrome for Testing" node tests/e2e.mjs [screenshot folder]
```
