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
- In a PDF, copy the selection with <kbd>⌘C</kbd> or <kbd>Ctrl+C</kbd>, tick one or more destinations, then click **Append**. When the extension cannot see a page selection, the side bar tells you when clipboard text is ready.
- **Undo** removes the last append, even if the notes were edited elsewhere since (up to 30 steps). **Clear** unticks everything.
- **Expand all** and **Collapse all**, to the right of the sparkle button, keep your ticks. During a search, collapsing leaves the paths to matching items visible.
- The **sparkle button** suggests with the help of AI where the selected text belongs: it replaces your ticks with its own and shows the first one. Check them, then click **Append**. Click the button again to stop it.
- Search ignores accents, accepts missing letters, and also matches parent titles: `cass moyen` finds *Moyen nouveau* in *Cassation.md*. <kbd>↓</kbd> or <kbd>Enter</kbd> goes to the best match, <kbd>Space</kbd> ticks it.

## How text is added

- As one bullet item, without blank lines around it, at the end of the item's own text and **before its first sub-heading**. For a note: before its first heading, after the properties.
- Successive paragraphs and lines are joined into one paragraph.
- Links, bold, italics, lists, tables and quotes become Markdown. Headings become bold text, so the structure of the note does not change. Images are left out.
- Page selections go through the clipboard first, so changes made by other extensions are kept. If the copy does not complete, nothing is written and the clipboard is restored. Appending directly from the clipboard leaves it unchanged.
- Direct clipboard appends use plain text when available. If a viewer supplies only HTML, as Better Belgian Constitutional Court does for citations, the text and links are converted to Markdown.

## AI suggestions

Enter the server address, model name and API key in the settings. Any server with an OpenAI-compatible *Chat Completions* API will do, including local ones. The approach comes from [smartsort](https://github.com/rafjaf/smartsort):

1. On your computer, every note and heading is compared with the selected text and the page title. Rare words count more, legal references most. An item gets credit for its title, but above all for the lines already filed under it.
2. The best matches, the headings around them and the list of notes are sent to the AI (about 90 rows, with short extracts), together with the selected text. It chooses one to three items, or none.
3. If the AI finds a branch promising, it can ask once to see its other sub-headings.

If no AI is set up, or if it fails, the best match of step 1 is ticked and the side bar says so. A server may refuse requests from browser extensions; for Ollama, set `OLLAMA_ORIGINS=chrome-extension://*`.

## Limits

- Extensions that modify copied text must do so with `event.clipboardData.setData()`. `navigator.clipboard.write()` is refused by Chrome while the side bar has focus; Obsidian Bridge then reports an error.
- Chrome blocks direct access to selections in its PDF viewer, the Chrome Web Store and `chrome://` pages. You can still append copied text. AI suggestions require a readable page selection.
- An Obsidian address contains titles, not line numbers. When a title occurs several times in a note, Obsidian Bridge looks for a path that leads to the right one, so the address may name a neighbouring heading (`Astreinte#Généralités`). In rare cases there is no such path: the nearest reachable heading opens, and the side bar says so.
- `.excalidraw.md` files and hidden folders are ignored.

## Development

There is no build step and there are no dependencies.

```sh
node --test tests/lib.test.mjs
CHROME="/path/to/Google Chrome for Testing" node tests/e2e.mjs [screenshot folder]
```
