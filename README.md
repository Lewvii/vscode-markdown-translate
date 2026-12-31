# MarkDown Preview Translate

Read any Markdown file in your own language. Translations appear next to the original text in VS Code's built-in preview, and your files are never changed.

![A Markdown preview with a translation under each paragraph](media/preview.png)

## Get started

1. Install the extension and open a Markdown file in a trusted workspace.
2. Open the preview with `Ctrl+Shift+V` (`Cmd+Shift+V` on macOS). Translation starts automatically.
3. Click the language code in the status bar to choose your language. The default is Simplified Chinese.

No account or API key is needed. Requires VS Code 1.95 or later.

## Everyday controls

| To do this | Use |
| --- | --- |
| Turn translation on or off in this window | The eye button at the top right of the preview |
| Change the language | Click the language code in the status bar |
| Change the service, or open AI settings | Hover over the language code in the status bar |
| Pause | **Cancel** in the progress notification |
| Translate what is missing after a pause or an error | **Retry Unfinished Translations** in the preview's `…` menu |

Code, formulas, images and text already in your language stay as they are.

## Use your own AI service

Google Translate is the default. To use OpenAI or any service with a compatible Chat Completions API, hover over the language code, select **Source**, then **AI Provider**, and fill in these settings:

| Setting | Value |
| --- | --- |
| `translationReview.endpoint` | Full URL, such as `https://api.openai.com/v1/chat/completions`. HTTP works only for local services. |
| `translationReview.model` | A model that the service offers |
| `translationReview.apiKey` | Your key. Leave it empty if the service does not need one. |

Translations appear paragraph by paragraph while the model writes, so long documents start showing results right away. Services that cannot stream still work.

To keep translation off when VS Code starts, set `translationReview.automatic` to `false`.

## Privacy

While translation is on, the text of the Markdown files you preview is sent to the selected service. Code, formulas and link addresses are not sent. Turn translation off before you preview confidential files.

Finished translations are cached on your computer in the extension's global storage folder (`translations.json`), keyed by service, language, model and source text, so reopening a file or restarting VS Code needs no new requests. Delete that file to clear the cache.

The API key is stored as plain text in your user settings. Clear it before you switch to another endpoint.

## If translation fails

- **Cannot connect, or Google redirects the request:** Check your network and the `http.proxy` setting. Google may block some networks and proxies.
- **Rate limit:** Google's free service is unofficial and has limits. Retry later or use an AI service.
- **Access denied:** Check the API key, endpoint and model.

[Changelog](CHANGELOG.md) · [Report an issue](https://github.com/Lewvii/vscode-markdown-translate/issues) · [MIT License](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.txt)
