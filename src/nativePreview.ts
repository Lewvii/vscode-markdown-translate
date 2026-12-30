import * as vscode from "vscode";

type NativePreview = {
  tab: vscode.Tab;
  group: vscode.TabGroup;
  input: vscode.TabInputWebview | vscode.TabInputCustom;
  label: string;
};

export function isMarkdownPreview(input: vscode.Tab["input"]): input is vscode.TabInputWebview | vscode.TabInputCustom {
  return (input instanceof vscode.TabInputWebview && input.viewType === "mainThreadWebview-markdown.preview")
    || (input instanceof vscode.TabInputCustom && input.viewType === "vscode.markdown.preview.editor");
}

export function activePreview(): NativePreview | undefined {
  const group = vscode.window.tabGroups.activeTabGroup;
  const tab = group.activeTab;
  if (!tab || !isMarkdownPreview(tab.input)) return undefined;
  return { tab, group, input: tab.input, label: tab.label };
}

function previewExists(preview: NativePreview): boolean {
  return vscode.window.tabGroups.all.includes(preview.group)
    && preview.group.tabs.includes(preview.tab)
    && ((preview.input instanceof vscode.TabInputWebview && preview.tab.input instanceof vscode.TabInputWebview
      && preview.input.viewType === preview.tab.input.viewType)
      || (preview.input instanceof vscode.TabInputCustom && preview.tab.input instanceof vscode.TabInputCustom
        && preview.input.viewType === preview.tab.input.viewType && preview.input.uri.toString() === preview.tab.input.uri.toString()))
    && preview.tab.label === preview.label;
}

function previewIsActive(preview: NativePreview): boolean {
  return previewExists(preview) && vscode.window.tabGroups.activeTabGroup === preview.group
    && preview.group.activeTab === preview.tab;
}

async function restorePreview(preview: NativePreview, signal: AbortSignal): Promise<boolean> {
  const groups = vscode.window.tabGroups.all.length;
  for (let attempt = 0; attempt < groups; attempt++) {
    if (signal.aborted || !previewExists(preview)) {
      return false;
    }
    if (vscode.window.tabGroups.activeTabGroup === preview.group) {
      break;
    }
    await vscode.commands.executeCommand("workbench.action.focusNextGroup");
  }
  if (signal.aborted || !previewExists(preview) || vscode.window.tabGroups.activeTabGroup !== preview.group) {
    return false;
  }
  if (previewIsActive(preview)) {
    return true;
  }
  const previousTab = preview.group.activeTab;
  return new Promise<boolean>((resolve) => {
    const finish = (restored: boolean): void => {
      clearTimeout(timer);
      tabs.dispose();
      groupsChanged.dispose();
      signal.removeEventListener("abort", cancel);
      resolve(restored);
    };
    const observe = (): void => {
      if (signal.aborted || !previewExists(preview) || vscode.window.tabGroups.activeTabGroup !== preview.group
        || (preview.group.activeTab !== previousTab && preview.group.activeTab !== preview.tab)) {
        finish(false);
      } else if (previewIsActive(preview)) {
        finish(true);
      }
    };
    const cancel = (): void => finish(false);
    const tabs = vscode.window.tabGroups.onDidChangeTabs(observe);
    const groupsChanged = vscode.window.tabGroups.onDidChangeTabGroups(observe);
    const timer = setTimeout(() => finish(false), 2_000);
    signal.addEventListener("abort", cancel, { once: true });
    const index = preview.group.tabs.indexOf(preview.tab);
    if (signal.aborted || index < 0 || !previewExists(preview)) {
      finish(false);
      return;
    }
    // This command does not return its internal openEditor promise, so watch tab events to confirm the focus.
    void vscode.commands.executeCommand("workbench.action.openEditorAtIndex", index).then(undefined, () => finish(false));
  });
}

async function resolveSource(preview: NativePreview, value: unknown, signal: AbortSignal): Promise<vscode.TextDocument | undefined> {
  if (!previewIsActive(preview) || signal.aborted) {
    return undefined;
  }
  if (preview.input instanceof vscode.TabInputCustom) {
    const uri = preview.input.uri;
    if (uri.scheme === "webview-panel" || (value instanceof vscode.Uri && value.toString() !== uri.toString())) {
      throw new Error("The preview source changed. Retry translation in the current Markdown preview.");
    }
    const document = await vscode.workspace.openTextDocument(uri);
    return !signal.aborted && previewIsActive(preview) ? document : undefined;
  }
  if (preview.tab.isPreview) {
    await vscode.commands.executeCommand("workbench.action.keepEditor");
    if (signal.aborted || !previewIsActive(preview)) {
      return undefined;
    }
  }
  const result: unknown = await vscode.commands.executeCommand("markdown.showSource");
  const editor = vscode.window.visibleTextEditors.find((candidate) => candidate === result);
  const sourceTab = vscode.window.tabGroups.activeTabGroup.activeTab;
  if (signal.aborted || !previewExists(preview)) {
    return undefined;
  }
  if (!editor || !(sourceTab?.input instanceof vscode.TabInputText)
    || sourceTab.input.uri.toString() !== editor.document.uri.toString()
    || editor.viewColumn !== vscode.window.tabGroups.activeTabGroup.viewColumn
    || editor.document.uri.scheme === "webview-panel") {
    throw new Error("Could not determine the exact preview source. No translation request was sent. Reopen the built-in Markdown preview and try again.");
  }
  if (!await restorePreview(preview, signal)) {
    if (!signal.aborted) {
      throw new Error("Could not restore the Markdown preview. No translation request was sent. Try again in that preview.");
    }
    return undefined;
  }
  return editor.document;
}

export async function resolvePreviewSource(preview: NativePreview, value: unknown, controller: AbortController) {
  const guard = () => {
    if (!previewExists(preview)) controller.abort();
  };
  const tabs = vscode.window.tabGroups.onDidChangeTabs(guard);
  const groups = vscode.window.tabGroups.onDidChangeTabGroups(guard);
  try {
    const document = await resolveSource(preview, value, controller.signal);
    return document && !document.isClosed && !controller.signal.aborted && previewIsActive(preview) ? document : undefined;
  } finally {
    tabs.dispose();
    groups.dispose();
  }
}
