import * as vscode from "vscode";

import { userSetting } from "./configuration";
import { isMarkdownPreview } from "./nativePreview";
import { resolveTargetLanguage, translationLanguages } from "./translationLanguages";

type SourcePick = vscode.QuickPickItem & { source: "ai" | "google" };
type LanguagePick = vscode.QuickPickItem & { code: string };
const customLanguageCode = "__custom__";
const translationSources: readonly SourcePick[] = [
  {
    source: "ai",
    label: "AI Provider",
    description: "ai · Use the configured API and model",
    detail: "Open Settings to configure the endpoint, model, and API key together.",
  },
  {
    source: "google",
    label: "Google Translate",
    description: "google · No API key required",
    detail: "Unofficial online service. Source text is sent to Google. The service may be rate-limited or unavailable. Translation sources will not switch automatically.",
  },
];

export function registerTranslationControls(context: vscode.ExtensionContext, automatic: () => boolean): () => void {
  const languageStatus = vscode.window.createStatusBarItem("translationReview.targetLanguage", vscode.StatusBarAlignment.Right, 100);
  const cancellation = new vscode.CancellationTokenSource();
  languageStatus.name = "MarkDown Preview Translate target language";

  const refreshContent = (): void => {
    let source: string;
    let targetLanguage: string;
    try {
      source = userSetting("source");
      targetLanguage = userSetting("targetLanguage");
    } catch (error) {
      languageStatus.text = "$(warning) Translation settings";
      languageStatus.tooltip = error instanceof Error ? error.message : "Check your translation settings.";
      languageStatus.accessibilityInformation = undefined;
      languageStatus.command = "translationReview.configure";
      return;
    }
    languageStatus.command = "translationReview.selectTargetLanguage";
    const language = resolveTargetLanguage(targetLanguage);
    const sourceChoice = translationSources.find((choice) => choice.source === source);
    const target = language?.label ?? targetLanguage;
    const state = automatic() ? "enabled" : "disabled";
    languageStatus.text = target || "Select Target Language";
    languageStatus.accessibilityInformation = { label: `Translate to ${target}. Automatic translation ${state}.` };
    const tooltip = new vscode.MarkdownString();
    tooltip.appendText(`Automatic translation is ${state}.\n\n`);
    tooltip.appendText(`Target language: ${target}. Click to change the target language.\n\n`);
    tooltip.appendText(`Current translation source: ${sourceChoice?.label ?? source}.\n\n`);
    tooltip.appendMarkdown("[Change translation source](command:translationReview.selectSource)");
    if (sourceChoice?.detail) tooltip.appendText(`\n\n${sourceChoice.detail}`);
    tooltip.isTrusted = { enabledCommands: ["translationReview.selectSource"] };
    languageStatus.tooltip = tooltip;
  };

  const refreshVisibility = (): void => {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    const visible = isMarkdownPreview(input)
      || (input instanceof vscode.TabInputText && vscode.workspace.textDocuments.some((document) =>
        !document.isClosed && document.languageId === "markdown" && document.uri.toString() === input.uri.toString()));
    if (visible) {
      languageStatus.show();
    } else {
      languageStatus.hide();
    }
  };

  context.subscriptions.push(
    languageStatus,
    new vscode.Disposable(() => {
      cancellation.cancel();
      cancellation.dispose();
    }),
    vscode.commands.registerCommand("translationReview.configure", () =>
      vscode.commands.executeCommand("workbench.action.openSettings", "translationReview")),
    vscode.commands.registerCommand("translationReview.selectSource", async () => {
      const current = userSetting("source");
      const selected = await vscode.window.showQuickPick(
        translationSources.map((source) => ({ ...source, picked: source.source === current })),
        {
          title: "Select translation source",
          placeHolder: "AI uses your configured API. Google is an unofficial online service with no API key required.",
          matchOnDescription: true,
          matchOnDetail: true,
        },
        cancellation.token,
      );
      if (!selected || cancellation.token.isCancellationRequested) return;
      const latest = vscode.workspace.getConfiguration("translationReview");
      if (userSetting("source") !== selected.source) {
        await latest.update("source", selected.source, vscode.ConfigurationTarget.Global);
      }
      if (selected.source === "ai" && !cancellation.token.isCancellationRequested) {
        await vscode.commands.executeCommand("translationReview.configure");
      }
    }),
    vscode.commands.registerCommand("translationReview.selectTargetLanguage", async () => {
      const current = userSetting("targetLanguage");
      const currentLanguage = resolveTargetLanguage(current);
      const languages: LanguagePick[] = translationLanguages.map((language) => ({
        code: language.code,
        label: language.label,
        picked: language.code === currentLanguage?.code,
      }));
      if (userSetting("source") === "ai") {
        languages.push({
          code: customLanguageCode,
          label: "Custom language",
        });
      }
      const selected = await vscode.window.showQuickPick(languages, {
        title: "Select target language",
        placeHolder: `Search by English language name. Current language: ${currentLanguage?.label ?? current}`,
      }, cancellation.token);
      if (!selected || cancellation.token.isCancellationRequested) return;
      let value = selected.code;
      if (value === customLanguageCode) {
        const custom = await vscode.window.showInputBox({
          title: "Enter a custom target language",
          prompt: "AI sends this name to your configured model as entered.",
          value: currentLanguage ? "" : current,
          ignoreFocusOut: true,
          validateInput: (input) => input.trim() ? undefined : "Enter a target language.",
        }, cancellation.token);
        if (custom === undefined || cancellation.token.isCancellationRequested) return;
        value = custom.trim();
      }
      if (userSetting("targetLanguage") !== value) {
        await vscode.workspace.getConfiguration("translationReview").update("targetLanguage", value, vscode.ConfigurationTarget.Global);
      }
    }),
    vscode.window.tabGroups.onDidChangeTabs(refreshVisibility),
    vscode.window.tabGroups.onDidChangeTabGroups(refreshVisibility),
    vscode.window.onDidChangeActiveTextEditor(refreshVisibility),
    vscode.workspace.onDidOpenTextDocument(refreshVisibility),
    vscode.workspace.onDidCloseTextDocument(refreshVisibility),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration("translationReview")) refreshContent();
    }),
  );
  refreshContent();
  refreshVisibility();
  return refreshContent;
}
