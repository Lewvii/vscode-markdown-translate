import { readFileSync } from "node:fs";
import * as path from "node:path";
import * as vscode from "vscode";

import { userSetting } from "./configuration";
import { isMarkdownPreview } from "./nativePreview";
import { validateAiProviderSettings } from "./translation";
import { resolveTargetLanguage, translationLanguages, type ResolvedTranslationLanguage } from "./translationLanguages";

export type TranslationControlState = {
  readonly kind: "disabled" | "translating" | "paused" | "idle";
};

type SourcePick = vscode.QuickPickItem & { source: "ai" | "google" };
type LanguagePick = vscode.QuickPickItem & { code?: string };
type CommandContribution = { readonly command?: unknown; readonly icon?: unknown };

const customLanguageCode = "__custom__";
const commonLanguageCodes = new Set(["zh-CN", "zh-TW", "en", "ja", "ko"]);
const translationSources: readonly SourcePick[] = [
  {
    source: "google",
    label: "Google Translate",
    description: "google · No API key required",
    detail: "Unofficial online service. Source text is sent to Google. The service may be rate-limited or unavailable. Translation sources will not switch automatically.",
  },
  {
    source: "ai",
    label: "AI Provider",
    description: "ai · Use the configured API and model",
    detail: "Uses your configured endpoint, model, and API key. Opens Settings automatically if setup is incomplete.",
  },
];

function needsAiConfiguration(): boolean {
  try {
    validateAiProviderSettings(
      { endpoint: userSetting("endpoint"), model: userSetting("model") },
      userSetting("apiKey"),
    );
    return false;
  } catch {
    return true;
  }
}

function loadCommandIconDataUris(context: vscode.ExtensionContext): ReadonlyMap<string, string> {
  const icons = new Map<string, string>();
  const root = context.extensionPath;
  const commands = (context.extension?.packageJSON as { contributes?: { commands?: unknown } } | undefined)?.contributes?.commands;
  if (typeof root !== "string" || !Array.isArray(commands)) return icons;
  const resolvedRoot = path.resolve(root);
  for (const entry of commands as readonly CommandContribution[]) {
    if (typeof entry.command !== "string") continue;
    const icon = typeof entry.icon === "string"
      ? entry.icon
      : (typeof entry.icon === "object" && entry.icon !== null && "dark" in entry.icon && typeof entry.icon.dark === "string"
        ? entry.icon.dark
        : undefined);
    if (!icon || !icon.toLowerCase().endsWith(".png")) continue;
    const fullPath = path.resolve(resolvedRoot, icon);
    if (path.relative(resolvedRoot, fullPath).startsWith("..")) continue;
    try {
      icons.set(entry.command, `data:image/png;base64,${readFileSync(fullPath).toString("base64")}`);
    } catch {
      // Ignore unreadable optional tooltip thumbnail.
    }
  }
  return icons;
}

function statusSummary(state: TranslationControlState): { readonly title: string; readonly speech: string } {
  switch (state.kind) {
    case "disabled":
      return { title: "Disabled", speech: "Automatic translation disabled." };
    case "translating":
      return { title: "Translating...", speech: "Translating Markdown preview." };
    case "paused":
      return { title: "Paused", speech: "Translation paused with unfinished paragraphs." };
    case "idle":
      return { title: "Enabled", speech: "Automatic translation enabled." };
  }
}

function sourceTag(state: TranslationControlState, source: string): string {
  if (state.kind === "disabled") return "Off";
  if (source === "google") return "Google";
  if (source === "ai") return "AI";
  return source || "Invalid";
}

function languageItem(language: ResolvedTranslationLanguage, picked = false): LanguagePick {
  return {
    code: language.code,
    label: language.label,
    description: language.code,
    picked,
  };
}

function buildLanguagePickerItems(current: string, source: string): LanguagePick[] {
  const trimmed = current.trim();
  const currentLanguage = resolveTargetLanguage(trimmed);
  const items: LanguagePick[] = [];
  const used = new Set<string>();

  if (currentLanguage) {
    items.push({ label: "Current", kind: vscode.QuickPickItemKind.Separator });
    items.push(languageItem(currentLanguage, true));
    used.add(currentLanguage.code);
  } else if (trimmed) {
    items.push({ label: "Current", kind: vscode.QuickPickItemKind.Separator });
    items.push({
      code: trimmed,
      label: trimmed,
      description: source === "google" ? "Not in Google list" : "Custom",
      picked: true,
    });
  }

  const common = translationLanguages.filter((language) => commonLanguageCodes.has(language.code) && !used.has(language.code));
  if (common.length) {
    items.push({ label: "Common", kind: vscode.QuickPickItemKind.Separator });
    for (const language of common) {
      items.push(languageItem(language));
      used.add(language.code);
    }
  }

  const rest = translationLanguages.filter((language) => !used.has(language.code));
  if (rest.length) {
    items.push({ label: "All languages", kind: vscode.QuickPickItemKind.Separator });
    for (const language of rest) items.push(languageItem(language));
  }

  if (source === "ai") {
    items.push({ label: "Custom", kind: vscode.QuickPickItemKind.Separator });
    items.push({
      code: customLanguageCode,
      label: "Custom language...",
      description: "Enter any language name for AI",
    });
  }
  return items;
}

export function registerTranslationControls(
  context: vscode.ExtensionContext,
  readState: () => TranslationControlState,
): () => void {
  const statusBar = vscode.window.createStatusBarItem("translationReview.targetLanguage", vscode.StatusBarAlignment.Right, 1000);
  const cancellation = new vscode.CancellationTokenSource();
  const commandIcons = loadCommandIconDataUris(context);
  let barVisible = false;

  statusBar.name = "MarkDown Preview Translate";

  const applyVisibility = (): void => {
    if (barVisible) statusBar.show();
    else statusBar.hide();
  };

  const refreshContent = (): void => {
    let source: string;
    let targetLanguage: string;
    let model: string | undefined;
    try {
      source = userSetting("source");
      targetLanguage = userSetting("targetLanguage").trim();
      if (source === "ai") model = userSetting("model").trim();
    } catch (error) {
      statusBar.text = "$(warning) Translation settings";
      statusBar.tooltip = error instanceof Error ? error.message : "Check your translation settings.";
      statusBar.accessibilityInformation = undefined;
      statusBar.command = "translationReview.configure";
      statusBar.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
      applyVisibility();
      return;
    }

    const state = readState();
    const language = resolveTargetLanguage(targetLanguage);
    const sourceChoice = translationSources.find((choice) => choice.source === source);
    const shortTarget = language?.code ?? (targetLanguage || "Select target");
    const targetName = language?.label ?? (targetLanguage || "Not set");
    const targetDetail = language ? `${language.label} (${language.code})` : targetName;
    const sourceLabel = sourceChoice?.label ?? (source || "Not set");
    const sourceDetail = source === "ai" && model ? `${sourceLabel} (${model})` : sourceLabel;
    const summary = statusSummary(state);
    const label = `${shortTarget} · ${sourceTag(state, source)}`;

    if (!sourceChoice && state.kind !== "disabled") {
      statusBar.text = `$(translation-review-mark) $(warning) ${shortTarget}`;
      statusBar.command = "translationReview.configure";
      statusBar.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
    } else if (state.kind === "translating") {
      statusBar.text = `$(translation-review-mark) $(loading~spin) ${label}`;
      statusBar.command = "translationReview.selectTargetLanguage";
      statusBar.backgroundColor = undefined;
    } else if (state.kind === "paused") {
      statusBar.text = `$(translation-review-mark) $(debug-pause) ${label}`;
      statusBar.command = "translationReview.retry";
      statusBar.backgroundColor = new vscode.ThemeColor("statusBarItem.warningBackground");
    } else {
      statusBar.text = `$(translation-review-mark) ${label}`;
      statusBar.command = "translationReview.selectTargetLanguage";
      statusBar.backgroundColor = undefined;
    }

    statusBar.accessibilityInformation = {
      label: `Translate to ${targetName} via ${sourceLabel}. ${summary.speech}`,
    };

    const activeInput = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    const actions: [label: string, command: string][] = [
      ["Language", "translationReview.selectTargetLanguage"],
      ["Source", "translationReview.selectSource"],
      state.kind === "disabled"
        ? ["Enable", "translationReview.translate"]
        : ["Disable", "translationReview.disableAutomatic"],
    ];
    if (state.kind === "paused") {
      actions.push(["Retry unfinished", "translationReview.retry"]);
    } else if (state.kind === "idle" && isMarkdownPreview(activeInput)) {
      actions.push(["Retry", "translationReview.retry"]);
    }
    if (source === "ai" || !sourceChoice) {
      actions.push([source === "ai" ? "AI Settings" : "Settings", "translationReview.configure"]);
    }

    const tooltip = new vscode.MarkdownString();
    const badgeUri = commandIcons.get(
      state.kind === "disabled" ? "translationReview.translate" : "translationReview.disableAutomatic",
    );
    if (badgeUri) {
      tooltip.supportHtml = true;
      tooltip.appendMarkdown(`<img src="${badgeUri}" width="24" height="24" /> **MarkDown Preview Translate** · ${summary.title}\n\n`);
    } else {
      tooltip.appendMarkdown(`**MarkDown Preview Translate** · ${summary.title}\n\n`);
    }
    tooltip.appendText(`Target: ${targetDetail}`);
    tooltip.appendMarkdown("  \n");
    tooltip.appendText(`Source: ${sourceDetail}`);
    tooltip.appendMarkdown("\n\n");
    tooltip.appendMarkdown(actions.map(([label, command]) => `[${label}](command:${command})`).join(" · "));
    if (sourceChoice?.detail) {
      tooltip.appendMarkdown("\n\n");
      tooltip.appendText(sourceChoice.detail);
    }
    tooltip.isTrusted = { enabledCommands: actions.map(([, command]) => command) };
    statusBar.tooltip = tooltip;
    applyVisibility();
  };

  const refreshVisibility = (): void => {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    barVisible = isMarkdownPreview(input)
      || (input instanceof vscode.TabInputText && vscode.workspace.textDocuments.some((document) =>
        !document.isClosed && document.languageId === "markdown" && document.uri.toString() === input.uri.toString()));
    if (barVisible) refreshContent();
    else applyVisibility();
  };

  context.subscriptions.push(
    statusBar,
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
          placeHolder: "Google Translate uses an unofficial service without an API key. AI uses your configured API.",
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
      if (selected.source === "ai" && !cancellation.token.isCancellationRequested && needsAiConfiguration()) {
        await vscode.commands.executeCommand("translationReview.configure");
      }
    }),
    vscode.commands.registerCommand("translationReview.selectTargetLanguage", async () => {
      const source = userSetting("source");
      const current = userSetting("targetLanguage").trim();
      const currentLanguage = resolveTargetLanguage(current);
      const currentDisplay = currentLanguage ? `${currentLanguage.label} (${currentLanguage.code})` : (current || "Not set");
      const selected = await vscode.window.showQuickPick(buildLanguagePickerItems(current, source), {
        title: "Select target language",
        placeHolder: `Search by language name or code. Current: ${currentDisplay}`,
        matchOnDescription: true,
      }, cancellation.token);
      if (!selected?.code || cancellation.token.isCancellationRequested) return;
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
