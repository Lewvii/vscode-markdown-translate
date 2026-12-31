# Changelog

## Unreleased

- Translated paragraphs now appear in the preview while translation is running instead of staying blank until it finishes.
- Translations are cached on disk, so reopening a document or restarting VS Code shows them without new requests.

- AI translations appear paragraph by paragraph while the model is still writing. Services that cannot stream still work.
- A long AI reply no longer times out while it keeps making progress.
- The first translation shows up as soon as it is ready.
- A temporary Google error is retried once and no longer stops the rest of the document.

## 0.5.17

- Google translations read more naturally. Paragraphs with bold text, links or inline code are now translated whole, with far fewer requests.
- Bold text, links and inline code can move to fit the word order of your language.
- One bad translation no longer stops the rest of the document, and valid translations are kept.
- AI translations of long documents appear sooner.
- Line wraps in the source no longer leave stray spaces in translations.
- The extension starts faster.
- Error messages explain redirected requests, which often mean that Google is blocking a network or proxy.
- The documentation is now in English.

## 0.5.16

- The status bar shows the language code and the current state. Hover over it for all controls.
- The language list is grouped and can be searched by language code.
- Switching to AI opens Settings only if something is missing.

## 0.5.15

- New icons.

## 0.5.14

- Google Translate is the default service. If you had already selected AI, nothing changes.
- The default AI model is `gpt-6-luna`.

## 0.5.13

- New command: **Retry Unfinished Translations**.
- Finished translations are kept after an error, a pause, an edit or a switch between previews.
- A missing OpenAI key is reported before any text is sent.

## 0.5.12

- Text already in your language is skipped. Simplified and Traditional Chinese are told apart.
- Turning translation off restores the original preview.

## 0.5.6

- New setting: `translationReview.automatic` controls whether translation is on when VS Code starts.

## 0.5.5

- Translation is on by default.

## 0.5.2

- The API key moved to the `translationReview.apiKey` user setting. Keys saved by earlier versions are not carried over.

## 0.5.0

- Renamed to MarkDown Preview Translate, with an English interface.

## 0.4.0

- The preview button turns automatic translation on or off.

## 0.3.0

- Added Google Translate and the language and service pickers.

## 0.2.0

- Translations appear in VS Code's built-in Markdown preview.

## 0.1.0

- First version.
