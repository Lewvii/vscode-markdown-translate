import type MarkdownIt from "markdown-it";
import * as vscode from "vscode";

import { readSettings, userSetting } from "./configuration";
import { translateFreeSegments } from "./freeTranslation";
import { activePreview, resolvePreviewSource } from "./nativePreview";
import { extendMarkdownIt, type Paragraph } from "./paragraphs";
import { PreviewSources, type Snapshot } from "./previewSources";
import { TranslationAuthenticationError } from "./translation";
import { translateSegments } from "./translationBatches";
import { TranslationCache, translationCacheKey, type CacheIdentity } from "./translationCache";
import { registerTranslationControls, type TranslationControlState } from "./translationControls";

type MarkdownExtension = { extendMarkdownIt(md: MarkdownIt): MarkdownIt };
// Milliseconds between preview refreshes. A preview reload takes a few hundred milliseconds in VS Code.
const REFRESH_INTERVAL = 1_000;
type TranslationRequest = {
  document: vscode.TextDocument;
  version: number;
  controller: AbortController;
  snapshot?: Snapshot;
};

export function activate(context: vscode.ExtensionContext): MarkdownExtension {
  let disposed = false;
  const sources = new PreviewSources();
  const cache = new TranslationCache(context.globalStorageUri?.fsPath);
  let automatic = false;
  try {
    automatic = userSetting("automatic");
  } catch (error) {
    reportError(error, 0);
  }
  let routing: AbortController | undefined;
  let active: TranslationRequest | undefined;
  let dynamicDocument: { tab: vscode.Tab; document: vscode.TextDocument } | undefined;
  let automaticTimer: NodeJS.Timeout | undefined;
  let refreshTimer: NodeJS.Timeout | undefined;
  let refreshedAt = 0;
  let refreshPending = false;
  let refreshQueued = false;
  let pending: "automatic" | "retry" | undefined;

  function activeDocument(): vscode.TextDocument | undefined {
    const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
    if (!tab) return undefined;
    if (tab.input instanceof vscode.TabInputCustom || tab.input instanceof vscode.TabInputText) {
      const uri = tab.input.uri.toString();
      return vscode.workspace.textDocuments.find(candidate => !candidate.isClosed && candidate.uri.toString() === uri);
    }
    if (tab.input instanceof vscode.TabInputWebview && dynamicDocument?.tab === tab && !dynamicDocument.document.isClosed) {
      return dynamicDocument.document;
    }
    return undefined;
  }

  function controlState(): TranslationControlState {
    if (!automatic) return { kind: "disabled" };
    const document = activeDocument();
    if (active && (!document || active.document === document)) return { kind: "translating" };
    if (document && sources.current(document)?.status === "paused") return { kind: "paused" };
    return { kind: "idle" };
  }

  const refreshControls = registerTranslationControls(context, controlState);

  function reportError(error: unknown, completed: number): void {
    const message = error instanceof Error ? error.message : "Translation failed. Please try again.";
    const detail = completed ? `${message} Kept translations for ${completed} completed paragraphs.` : message;
    if (error instanceof TranslationAuthenticationError) {
      void vscode.window.showErrorMessage(detail, "Configure AI Provider").then(action => {
        if (action && !disposed) void vscode.commands.executeCommand("translationReview.configure");
      });
    } else {
      void vscode.window.showErrorMessage(detail);
    }
  }

  function scheduleAutomatic(): void {
    if (!automatic || disposed) return;
    clearTimeout(automaticTimer);
    automaticTimer = setTimeout(() => {
      automaticTimer = undefined;
      void translate();
    }, 150);
  }

  // The built-in preview reloads its entire webview on every refresh. Refreshing faster than it can reload leaves the
  // preview blank until the updates stop, so wait between refreshes and show the first one at once.
  function scheduleRefresh(): void {
    refreshQueued = true;
    if (refreshTimer || refreshPending) return;
    refreshTimer = setTimeout(refresh, Math.max(0, refreshedAt + REFRESH_INTERVAL - Date.now()));
  }

  function refresh(): void {
    clearTimeout(refreshTimer);
    refreshTimer = undefined;
    if (disposed) return;
    refreshQueued = false;
    if (refreshPending) {
      refreshQueued = true;
      return;
    }
    refreshPending = true;
    refreshedAt = Date.now();
    void (async () => {
      try {
        await vscode.commands.executeCommand("markdown.preview.refresh");
      } catch {
        void vscode.window.showErrorMessage("Could not refresh the built-in Markdown preview. Please reopen it.");
      } finally {
        refreshPending = false;
        if (refreshQueued) scheduleRefresh();
      }
    })();
  }

  function reset(): void {
    clearTimeout(automaticTimer);
    pending = undefined;
    routing?.abort();
    active?.controller.abort();
    dynamicDocument = undefined;
    sources.clear();
    refreshControls();
    refresh();
    scheduleAutomatic();
  }

  function lookup(uri: string, paragraphs: readonly Paragraph[]): ReadonlyMap<string, string> | undefined {
    const document = vscode.workspace.textDocuments.find(candidate => !candidate.isClosed && candidate.uri.toString() === uri);
    if (!document) return undefined;
    const snapshot = sources.capture(document, paragraphs);
    if (active?.document === document) {
      if (isCurrent(active)) return snapshot.translations;
      active.controller.abort();
    }
    // A dynamic preview can navigate between files with the same name without changing its tab or focus.
    // Rendering only schedules a check. The source file is still confirmed before any request is sent.
    const preview = activePreview();
    const dynamic = preview?.input instanceof vscode.TabInputWebview;
    const selected = preview?.input instanceof vscode.TabInputCustom && preview.input.uri.toString() === uri;
    if ((dynamic && active) || ((dynamic || selected) && snapshot.status === "ready")) scheduleAutomatic();
    return snapshot.translations;
  }

  function isCurrent(request: TranslationRequest): boolean {
    return active === request && !request.controller.signal.aborted
      && !request.document.isClosed && request.document.version === request.version
      && (!request.snapshot || request.snapshot === sources.current(request.document));
  }

  async function translateSnapshot(request: TranslationRequest, source: Snapshot): Promise<void> {
    const { controller } = request;
    if (!source.paragraphs.length) {
      source.status = "complete";
      return;
    }
    const settings = readSettings();
    const identity: CacheIdentity = settings.source === "google"
      ? { source: settings.source, targetLanguage: settings.targetLanguage }
      : { source: settings.source, targetLanguage: settings.targetLanguage, endpoint: settings.endpoint.trim(), model: settings.model.trim() };
    const { findTargetLanguageTexts } = await import("./languageDetection.mjs");
    if (!isCurrent(request)) return;
    const skipped = findTargetLanguageTexts(source.paragraphs.map(item => item.text), settings.targetLanguage);
    let reused = false;
    const paragraphs = source.paragraphs.filter(item => {
      if (!skipped.has(item.text)) {
        if (source.translations.has(item.id)) return false;
        const translation = cache.get(translationCacheKey(item, identity));
        if (translation === undefined) return true;
        source.translations.set(item.id, translation);
        reused = true;
        return false;
      }
      // An edit can change the detected language of a short heading, so drop a translation that no longer applies.
      if (source.translations.delete(item.id)) scheduleRefresh();
      return false;
    });
    if (reused) scheduleRefresh();
    if (!paragraphs.length) {
      source.status = "complete";
      return;
    }

    const total = paragraphs.length;
    await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification, title: "Translating Markdown Preview", cancellable: true,
    }, async (progress, token) => {
      const pause = () => {
        if (!isCurrent(request)) return;
        source.status = "paused";
        controller.abort();
        refreshControls();
      };
      const cancellation = token.onCancellationRequested(pause);
      try {
        if (token.isCancellationRequested) pause();
        if (!isCurrent(request)) return;
        let completed = 0;
        const paragraphsById = new Map(source.paragraphs.map(item => [item.id, item]));
        progress.report({ message: `0 / ${total}` });
        const publish = (translations: ReadonlyMap<string, string>): void => {
          if (!isCurrent(request)) {
            controller.abort();
            return;
          }
          for (const [id, text] of translations) {
            source.translations.set(id, text);
            const paragraph = paragraphsById.get(id);
            if (paragraph) cache.set(translationCacheKey(paragraph, identity), text);
          }
          completed += translations.size;
          progress.report({ increment: 100 * translations.size / total, message: `${completed} / ${total}` });
          scheduleRefresh();
        };
        if (settings.source === "google") {
          await translateFreeSegments(paragraphs, settings.targetLanguage, controller.signal, publish);
        } else {
          await translateSegments(paragraphs, settings, settings.apiKey, controller.signal, publish);
        }
        if (isCurrent(request)) {
          source.status = "complete";
          refreshControls();
        }
      } finally {
        cancellation.dispose();
      }
    });
  }

  async function translate(value?: unknown, retry = false): Promise<void> {
    if (!automatic || disposed || !vscode.workspace.isTrusted) return;
    if (routing) {
      if (retry) pending = "retry";
      else pending ??= "automatic";
      return;
    }
    const preview = activePreview();
    if (!preview) return;
    const controller = new AbortController();
    routing = controller;
    let document: vscode.TextDocument | undefined;
    try {
      document = await resolvePreviewSource(preview, value, controller);
    } catch (error) {
      if (!controller.signal.aborted) reportError(error, 0);
    } finally {
      routing = undefined;
    }
    retry ||= pending === "retry";
    if (pending === "automatic" || activePreview()?.tab !== preview.tab) scheduleAutomatic();
    pending = undefined;
    if (!document || controller.signal.aborted) return;
    if (preview.input instanceof vscode.TabInputWebview) {
      dynamicDocument = { tab: preview.tab, document };
      refreshControls();
    }

    if (active?.document === document && isCurrent(active)) {
      if (retry) void vscode.window.showInformationMessage("Translation is already in progress for this preview.");
      return;
    }
    active?.controller.abort();
    const existing = sources.current(document);
    if (existing?.status === "complete") {
      if (retry) void vscode.window.showInformationMessage("There are no unfinished translations in this preview.");
      return;
    }
    if (existing?.status === "paused" && !retry) return;

    const request: TranslationRequest = { document, version: document.version, controller };
    active = request;
    refreshControls();
    try {
      const source = await sources.read(document, controller.signal);
      request.snapshot = source;
      if (!source || !isCurrent(request)) return;
      source.status = "ready";
      await translateSnapshot(request, source);
    } catch (error) {
      if (!isCurrent(request)) return;
      if (request.snapshot) request.snapshot.status = "paused";
      reportError(error, request.snapshot?.translations.size ?? 0);
    } finally {
      if (active === request) {
        active = undefined;
        refreshControls();
        if (refreshTimer) refresh();
      }
    }
  }

  async function setAutomatic(enabled: boolean, value?: unknown): Promise<void> {
    if (automatic === enabled || disposed) return;
    if (enabled && !vscode.workspace.isTrusted) {
      void vscode.window.showErrorMessage("Trust this workspace before using translation services.");
      return;
    }
    automatic = enabled;
    refreshControls();
    if (!enabled) reset();
    await vscode.commands.executeCommand("setContext", "translationReview.automatic", enabled);
    if (enabled) await translate(value);
  }

  // Confirming the source of a dynamic preview briefly switches tabs. Ignore the focus events it causes.
  function observePreview(): void {
    if (!routing) scheduleAutomatic();
  }

  void vscode.commands.executeCommand("setContext", "translationReview.automatic", automatic);
  context.subscriptions.push(
    sources,
    cache,
    vscode.commands.registerCommand("translationReview.translate", value => setAutomatic(true, value)),
    vscode.commands.registerCommand("translationReview.disableAutomatic", () => setAutomatic(false)),
    vscode.commands.registerCommand("translationReview.retry", () => translate(undefined, true)),
    vscode.window.tabGroups.onDidChangeTabs(observePreview),
    vscode.window.tabGroups.onDidChangeTabGroups(observePreview),
    vscode.workspace.onDidChangeTextDocument(({ document }) => {
      if (active?.document === document && document.version !== active.version) active.controller.abort();
      refreshControls();
    }),
    vscode.workspace.onDidCloseTextDocument(document => {
      if (active?.document === document) active.controller.abort();
      if (dynamicDocument?.document === document) dynamicDocument = undefined;
      sources.forget(document);
      refreshControls();
    }),
    vscode.workspace.onDidChangeConfiguration(event => {
      if (["source", "endpoint", "model", "apiKey", "targetLanguage"].some(key => event.affectsConfiguration(`translationReview.${key}`))) {
        reset();
      }
    }),
    new vscode.Disposable(() => {
      disposed = true;
      reset();
    }),
  );
  scheduleAutomatic();
  return { extendMarkdownIt: md => extendMarkdownIt(md, lookup, () => automatic && !disposed) };
}
