import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createRequire } from "node:module";
import { compileFunction } from "node:vm";
import MarkdownIt from "markdown-it";

class Disposable {
  constructor(readonly dispose: () => void) {}
}

class EventEmitter<T> {
  private readonly listeners = new Set<(value: T) => void>();
  event = (listener: (value: T) => void) => {
    this.listeners.add(listener);
    return new Disposable(() => this.listeners.delete(listener));
  };
  fire(value: T) {
    for (const listener of this.listeners) listener(value);
  }
  dispose() { this.listeners.clear(); }
}

class Uri {
  constructor(private readonly value: string) {}
  toString() { return this.value; }
}

class TabInputCustom {
  readonly viewType = "vscode.markdown.preview.editor";
  constructor(readonly uri: Uri) {}
}

class TabInputWebview {
  readonly viewType = "mainThreadWebview-markdown.preview";
}

class TabInputText {
  constructor(readonly uri: Uri) {}
}

type Tab = { input: TabInputCustom | TabInputWebview | TabInputText };

class CancellationTokenSource {
  private readonly cancelled = new EventEmitter<void>();
  readonly token = { isCancellationRequested: false, onCancellationRequested: this.cancelled.event };
  cancel() {
    this.token.isCancellationRequested = true;
    this.cancelled.fire();
  }
  dispose() { this.cancelled.dispose(); }
}

type Document = { uri: Uri; version: number; text: string };
type Extension = {
  activate(context: {
    subscriptions: Disposable[];
    extensionPath?: string;
    extension?: { packageJSON?: unknown };
    globalStorageUri?: { fsPath: string };
  }): { extendMarkdownIt(md: MarkdownIt): MarkdownIt };
};

// Load the production build named by main in package.json. Only the host API and the network are replaced.
const entry = require.resolve(process.cwd());
const manifest = process.env.npm_package_json ?? require("node:module").findPackageJSON(".", entry);
const packageJSON = JSON.parse(readFileSync(manifest, "utf8"));
const defaults = packageJSON.contributes.configuration.properties;
const requireFromEntry = createRequire(entry);
const load = compileFunction(readFileSync(entry, "utf8"), ["require", "module", "exports"]);

type QuickPickItem = { label: string; description?: string; detail?: string; kind?: number; picked?: boolean; code?: string; source?: string };
type QuickPickCall = { items: QuickPickItem[]; options: Record<string, unknown> };
type StatusBarState = {
  id: string;
  priority?: number;
  text?: string;
  tooltip?: unknown;
  command?: string;
  name?: string;
  color?: unknown;
  backgroundColor?: unknown;
  accessibilityInformation?: { label: string };
  visible: boolean;
  show(): void;
  hide(): void;
  dispose(): void;
};

class ThemeColor {
  constructor(readonly id: string) {}
}

class MarkdownString {
  value = "";
  supportHtml?: boolean;
  isTrusted?: boolean | { readonly enabledCommands: readonly string[] };
  appendText(text: string) { this.value += text; }
  appendMarkdown(markdown: string) { this.value += markdown; }
}

function preview(t: TestContext, automatic = true, storage = mkdtempSync(join(tmpdir(), "translate-cache-"))) {
  try { t.mock.timers.enable({ apis: ["setTimeout"] }); } catch { /* Already enabled for this test. */ }
  t.after(() => rmSync(storage, { recursive: true, force: true }));
  const subscriptions: Disposable[] = [];
  const commands = new Map<string, () => Promise<void>>();
  const settings = new Map<string, unknown>([["automatic", automatic]]);
  const tabs = new EventEmitter<void>();
  const edits = new EventEmitter<{ document: Document }>();
  const closed = new EventEmitter<Document>();
  const config = new EventEmitter<{ affectsConfiguration(name: string): boolean }>();
  const documents: Document[] = [];
  const group = { tabs: [] as Tab[], activeTab: undefined as Tab | undefined, viewColumn: 1 };
  const webview = { input: new TabInputWebview() };
  let dynamicSource: Document | undefined;
  const visibleTextEditors: { document: Document; viewColumn: number }[] = [];
  const errors: string[] = [];
  const notices: string[] = [];
  const openedSettings: string[] = [];
  const quickPicks: QuickPickCall[] = [];
  let pickHandler: ((items: QuickPickItem[], options: Record<string, unknown>) => QuickPickItem | undefined) | undefined;
  let inputHandler: ((options: Record<string, unknown>) => string | undefined) | undefined;
  const statusBars = new Map<string, StatusBarState>();
  const sent: string[] = [];
  let refreshes = 0;
  let progress: CancellationTokenSource | undefined;
  let respond = async (text: string, _signal: AbortSignal) => Response.json([[[`译文 ${text}`]]]);
  t.mock.method(globalThis, "fetch", async (input: URL, init: RequestInit) => {
    const text = input.searchParams.get("q");
    assert(text && init.signal);
    sent.push(text);
    return respond(text, init.signal);
  });
  const host = {
    Disposable, EventEmitter, Uri, TabInputCustom, TabInputText, TabInputWebview,
    CancellationTokenSource, ThemeColor,
    StatusBarAlignment: { Left: 1, Right: 2 }, ProgressLocation: {},
    QuickPickItemKind: { Separator: -1, Default: 0 },
    ConfigurationTarget: { Global: 1 },
    MarkdownString,
    commands: {
      registerCommand(name: string, handler: () => Promise<void>) {
        commands.set(name, handler);
        return new Disposable(() => commands.delete(name));
      },
      async executeCommand(name: string, arg?: unknown): Promise<unknown> {
        if (name === "markdown.showSource") {
          assert(dynamicSource);
          const editor = { document: dynamicSource, viewColumn: group.viewColumn };
          visibleTextEditors.push(editor);
          group.activeTab = { input: new TabInputText(dynamicSource.uri) };
          tabs.fire();
          return editor;
        }
        if (name === "workbench.action.openEditorAtIndex") {
          group.activeTab = group.tabs[arg as number];
          tabs.fire();
          return;
        }
        if (name === "workbench.action.openSettings") {
          openedSettings.push(String(arg ?? ""));
          return;
        }
        if (name === "markdown.preview.refresh") {
          refreshes++;
          for (const document of documents) render(document);
        } else if (name !== "setContext") {
          const handler = commands.get(name);
          if (handler) return handler();
          assert.fail(`Unexpected command ${name}`);
        }
        return undefined;
      },
    },
    window: {
      visibleTextEditors,
      createStatusBarItem: (id: string, _alignment?: number, priority?: number) => {
        const item: StatusBarState = {
          id, priority, visible: false,
          show() { this.visible = true; },
          hide() { this.visible = false; },
          dispose() { this.visible = false; },
        };
        statusBars.set(id, item);
        return item;
      },
      onDidChangeActiveTextEditor: tabs.event,
      tabGroups: { activeTabGroup: group, all: [group], onDidChangeTabs: tabs.event, onDidChangeTabGroups: tabs.event },
      withProgress: (_options: unknown, run: (reporter: unknown, token: unknown) => Promise<void>) => {
        progress = new CancellationTokenSource();
        return run({ report() {} }, progress.token);
      },
      async showQuickPick(items: QuickPickItem[], options: Record<string, unknown>) {
        quickPicks.push({ items, options });
        return pickHandler?.(items, options);
      },
      async showInputBox(options: Record<string, unknown>) {
        return inputHandler?.(options);
      },
      async showErrorMessage(message: string) { errors.push(message); },
      async showInformationMessage(message: string) { notices.push(message); },
    },
    workspace: {
      isTrusted: true, textDocuments: documents,
      getConfiguration: () => ({
        get: (key: string) => settings.get(key),
        inspect: (key: string) => ({
          globalValue: settings.get(key),
          defaultValue: defaults[`translationReview.${key}`].default,
        }),
        async update(key: string, value: unknown) {
          settings.set(key, value);
          config.fire({ affectsConfiguration: name => name === `translationReview.${key}` });
        },
      }),
      openTextDocument: async (uri: Uri) => documents.find(document => document.uri === uri),
      onDidOpenTextDocument: new EventEmitter<Document>().event,
      onDidChangeTextDocument: edits.event,
      onDidCloseTextDocument: closed.event,
      onDidChangeConfiguration: config.event,
    },
  };
  const mod = { exports: {} as Extension };
  load((name: string) => name === "vscode" ? host : requireFromEntry(name), mod, mod.exports);
  const md = mod.exports.activate({
    subscriptions,
    extensionPath: process.cwd(),
    extension: { packageJSON },
    globalStorageUri: { fsPath: storage },
  }).extendMarkdownIt(new MarkdownIt());
  t.after(() => { for (const item of subscriptions) item.dispose(); });

  function render(document: Document) {
    return md.render(document.text, { currentDocument: document.uri });
  }
  function focus(document: Document) {
    group.activeTab = group.tabs.find(tab => tab.input instanceof TabInputCustom && tab.input.uri === document.uri);
    tabs.fire();
    return render(document);
  }
  const statusBar = statusBars.get("translationReview.targetLanguage")!;
  return {
    subscriptions,
    sent, errors, notices, statusBar, statusBars, openedSettings, quickPicks, render, focus,
    get refreshes() { return refreshes; },
    setResponse(handler: typeof respond) { respond = handler; },
    setQuickPick(handler: typeof pickHandler) { pickHandler = handler; },
    setInputBox(handler: typeof inputHandler) { inputHandler = handler; },
    cancel() { progress?.cancel(); },
    navigate(document: Document) {
      dynamicSource = document;
      if (group.activeTab !== webview) {
        group.tabs.push(webview);
        group.activeTab = webview;
        tabs.fire();
      }
      return render(document);
    },
    close(document: Document) {
      documents.splice(documents.indexOf(document), 1);
      closed.fire(document);
    },
    async command(id: string) {
      const command = commands.get(`translationReview.${id}`);
      assert(command, id);
      await command();
    },
    open(text: string) {
      const document = { text, uri: new Uri(`file:///${documents.length}/notes.md`), version: 1 };
      documents.push(document);
      group.tabs.push({ input: new TabInputCustom(document.uri) });
      focus(document);
      return document;
    },
    edit(document: Document, text: string) {
      document.version++;
      document.text = text;
      edits.fire({ document });
      return render(document);
    },
    configure(key: string, value: unknown) {
      settings.set(key, value);
      config.fire({ affectsConfiguration: name => name === `translationReview.${key}` });
    },
    async settle() {
      t.mock.timers.tick(500);
      await setImmediate();
    },
  };
}

test("uses Google by default and never falls back to it once AI is selected", async t => {
  const app = preview(t);
  const document = app.open("Hello world");
  await app.settle();
  assert.deepEqual(app.sent, ["Hello world"]);
  assert.match(app.render(document), /译文 Hello world/);
  app.configure("source", "ai");
  await app.settle();
  assert.match(app.errors[0], /OpenAI API key/);
  assert.deepEqual(app.sent, ["Hello world"]);
});

test("uses the default AI model and keeps a model chosen by the user", async t => {
  const app = preview(t);
  const models: string[] = [];
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    models.push(body.model);
    const { segments } = JSON.parse(body.messages[1].content);
    const content = JSON.stringify({ segments: [{ id: segments[0].id, text: "你好，世界" }] });
    return Response.json({ choices: [{ finish_reason: "stop", message: { role: "assistant", content } }] });
  });
  app.configure("source", "ai");
  app.configure("apiKey", "test-key");
  const document = app.open("Hello world");
  await app.settle();
  assert.deepEqual(models, ["gpt-6-luna"]);
  assert.match(app.render(document), /你好，世界/);
  app.configure("model", "custom-model");
  await app.settle();
  assert.deepEqual(models, ["gpt-6-luna", "custom-model"]);
  assert.deepEqual(app.errors, []);
});

test("enable and disable commands are idempotent, and disabling clears every translation", async t => {
  const app = preview(t, false);
  const doc = app.open("Install");
  await app.command("disableAutomatic");
  await app.settle();
  assert.deepEqual(app.sent, []);
  await app.command("translate");
  await app.command("translate");
  assert.match(app.render(doc), /译文 Install/);
  await app.command("disableAutomatic");
  await app.command("disableAutomatic");
  await app.settle();
  assert.doesNotMatch(app.render(doc), /译文/);
  assert.deepEqual(app.sent, ["Install"]);
});

test("reuses unchanged paragraphs that moved, retranslates changed text and reuses cached text after a link target changes", async t => {
  const app = preview(t);
  const doc = app.open("Install\n\n[Guide](first.md)\n\nOld");
  await app.settle();
  assert.match(app.render(doc), /译文 Old/);
  const updated = app.edit(doc, "New\n\nInstall\n\n[Guide](second.md)");
  assert.doesNotMatch(updated, /译文 Old|译文 Guide/);
  assert.match(updated, /译文 Install/);
  await app.settle();
  assert.deepEqual(app.sent, ["Install", "Guide", "Old", "New"]);
  assert.match(app.render(doc), /href="second.md">译文 Guide/);
  app.configure("targetLanguage", "fr");
  assert.doesNotMatch(app.render(doc), /译文/);
  await app.settle();
  assert.deepEqual(app.sent.slice(4), ["New", "Install", "Guide"]);
});

test("switching previews cancels the old request, resumes on return and drops late results", async t => {
  const app = preview(t);
  let release!: () => void;
  const late = new Promise<void>(resolve => { release = resolve; });
  app.setResponse(async text => {
    if (text === "First" && app.sent.length === 1) {
      await late;
      return Response.json([[["迟到"]]]);
    }
    return Response.json([[[`译文 ${text}`]]]);
  });
  const first = app.open("First");
  await app.settle();
  app.open("Second");
  await app.settle();
  release();
  await setImmediate();
  assert.doesNotMatch(app.focus(first), /迟到/);
  await app.settle();
  assert.deepEqual(app.sent, ["First", "Second", "First"]);
  assert.match(app.render(first), /译文 First/);
  assert.deepEqual(app.errors, []);
});

test("stops automatic requests after a failure and retries only unfinished paragraphs", async t => {
  const app = preview(t);
  app.setResponse(async text => {
    if (text === "Second" && app.sent.length <= 2) {
      await setImmediate();
      return new Response(null, { status: 429 });
    }
    return Response.json([[[`译文 ${text}`]]]);
  });
  const doc = app.open("First\n\nSecond");
  await app.settle();
  await setImmediate();
  app.focus(doc);
  await app.settle();
  assert.match(app.render(doc), /译文 First/);
  assert.equal(app.errors.length, 1);
  assert.deepEqual(app.sent, ["First", "Second"]);
  await app.command("retry");
  assert.deepEqual(app.sent, ["First", "Second", "Second"]);
  assert.match(app.render(doc), /译文 Second/);
  assert.deepEqual(app.notices, []);
  await app.command("retry");
  assert.deepEqual(app.sent, ["First", "Second", "Second"]);
  assert.match(app.notices[0], /no unfinished translations/);
});

test("stays paused after the user cancels until a manual retry", async t => {
  const app = preview(t);
  app.setResponse(async (_text, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
  }));
  const doc = app.open("Retry");
  await app.settle();
  app.cancel();
  await setImmediate();
  app.focus(doc);
  await app.settle();
  assert.deepEqual(app.sent, ["Retry"]);
  app.setResponse(async () => Response.json([[["重试"]]]));
  await app.command("retry");
  assert.match(app.render(doc), /重试/);
  assert.deepEqual(app.errors, []);
});

test("reuses cached translations after a document is closed and reopened", async t => {
  const app = preview(t);
  const doc = app.open("Hello world");
  await app.settle();
  assert.deepEqual(app.sent, ["Hello world"]);
  app.close(doc);
  const reopened = app.open("Hello world");
  await app.settle();
  assert.deepEqual(app.sent, ["Hello world"]);
  assert.match(app.render(reopened), /译文 Hello world/);
  app.configure("targetLanguage", "fr");
  await app.settle();
  assert.deepEqual(app.sent, ["Hello world", "Hello world"]);
  assert.deepEqual(app.errors, []);
});

test("keeps cached translations on disk across extension restarts", async t => {
  const storage = mkdtempSync(join(tmpdir(), "translate-cache-"));
  const first = preview(t, true, storage);
  first.open("Hello world");
  await first.settle();
  t.mock.timers.tick(1_000);
  for (const item of first.subscriptions) item.dispose();
  const second = preview(t, true, storage);
  const doc = second.open("Hello world");
  await second.settle();
  assert.deepEqual(second.sent, []);
  assert.match(second.render(doc), /译文 Hello world/);
});

test("refreshes the preview once for translations that finish close together", async t => {
  const app = preview(t);
  const doc = app.open("First\n\nSecond\n\nThird\n\nFourth");
  await app.settle();
  await app.settle();
  assert.equal(app.sent.length, 4);
  assert.equal(app.refreshes, 1);
  assert.equal(app.render(doc).match(/译文/g)?.length, 4);
});

test("waits between preview refreshes so the preview can finish reloading", async t => {
  const app = preview(t);
  const releases: (() => void)[] = [];
  app.setResponse(async text => {
    await new Promise<void>(resolve => releases.push(resolve));
    return Response.json([[[`译文 ${text}`]]]);
  });
  const doc = app.open("First\n\nSecond\n\nThird");
  t.mock.timers.tick(200);
  await setImmediate();
  assert.equal(releases.length, 3);
  releases.shift()!();
  await setImmediate();
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(app.refreshes, 1);
  releases.shift()!();
  await setImmediate();
  t.mock.timers.tick(500);
  await setImmediate();
  assert.equal(app.refreshes, 1);
  t.mock.timers.tick(600);
  await setImmediate();
  assert.equal(app.refreshes, 2);
  releases.shift()!();
  await setImmediate();
  assert.equal(app.refreshes, 3);
  assert.equal(app.render(doc).match(/译文/g)?.length, 3);
});

test("follows a dynamic preview between files with the same name without a title or focus change", async t => {
  const app = preview(t);
  const first = app.open("First");
  const second = app.open("Second");
  app.navigate(first);
  await app.settle();
  assert.deepEqual(app.sent, ["First"]);
  app.navigate(second);
  await app.settle();
  assert.deepEqual(app.sent, ["First", "Second"]);
  assert.match(app.navigate(first), /译文 First/);
  await app.settle();
  assert.deepEqual(app.sent, ["First", "Second"]);
  assert.deepEqual(app.errors, []);
});

test("keeps repeated paragraphs separate by position and never swaps their translations after an edit", async t => {
  const app = preview(t);
  app.setResponse(async () => Response.json([[[`译文${app.sent.length}`]]]));
  const doc = app.open("Same\n\nSame");
  await app.settle();
  assert.match(app.render(doc), /译文1[\s\S]+译文2/);
  assert.doesNotMatch(app.edit(doc, "Same"), /译文/);
  await app.settle();
  assert.deepEqual(app.sent, ["Same", "Same"]);
  assert.doesNotMatch(app.render(doc), /译文1/);
  assert.match(app.render(doc), /译文2/);
});

for (const action of ["disabling", "editing", "closing", "changing settings"]) {
  test(`a response that arrives after ${action} does not restore the old translation`, async t => {
    const app = preview(t);
    let signal!: AbortSignal;
    let release!: () => void;
    const late = new Promise<void>(resolve => { release = resolve; });
    app.setResponse(async (_text, requestSignal) => {
      signal = requestSignal;
      await late;
      return Response.json([[["过期译文"]]]);
    });
    const doc = app.open("Old");
    await app.settle();
    if (action === "disabling") await app.command("disableAutomatic");
    if (action === "editing") app.edit(doc, "New");
    if (action === "closing") app.close(doc);
    if (action === "changing settings") app.configure("targetLanguage", "de");
    assert.equal(signal.aborted, true);
    release();
    await setImmediate();
    assert.doesNotMatch(app.render(doc), /过期译文/);
    assert.deepEqual(app.errors, []);
  });
}

test("returning a dynamic preview to a finished page stops the request for the previous page", async t => {
  const app = preview(t);
  const first = app.open("First");
  const second = app.open("Second");
  app.navigate(first);
  await app.settle();
  let current!: AbortSignal;
  app.setResponse(async (_text, signal) => new Promise((_resolve, reject) => {
    current = signal;
    signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
  }));
  app.navigate(second);
  await app.settle();
  assert.equal(current.aborted, false);
  assert.match(app.navigate(first), /译文 First/);
  await app.settle();
  assert.equal(current.aborted, true);
  assert.deepEqual(app.sent, ["First", "Second"]);
  assert.deepEqual(app.errors, []);
});

test("the status bar shows the static anime mark and language code across translating, paused, AI and disabled states", async t => {
  const app = preview(t);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  app.setResponse(async (text, signal) => {
    if (text === "Slow") {
      await new Promise<void>((resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
        void gate.then(resolve);
      });
    }
    return Response.json([[[`译文 ${text}`]]]);
  });

  const doc = app.open("Slow");
  assert.equal(app.statusBars.size, 1);
  assert.equal(app.statusBar.visible, true);
  assert.equal(app.statusBar.text, "$(translation-review-mark) zh-CN · Google");
  assert.equal(app.statusBar.command, "translationReview.selectTargetLanguage");
  const initialTooltip = app.statusBar.tooltip as MarkdownString;
  assert.equal(initialTooltip.supportHtml, true);
  assert.match(initialTooltip.value, /data:image\/png;base64,/);
  await app.settle();
  assert.equal(app.statusBar.text, "$(translation-review-mark) $(loading~spin) zh-CN · Google");

  app.cancel();
  await setImmediate();
  assert.equal(app.statusBar.text, "$(translation-review-mark) $(debug-pause) zh-CN · Google");
  assert.equal(app.statusBar.command, "translationReview.retry");
  assert.deepEqual(app.statusBar.backgroundColor, new ThemeColor("statusBarItem.warningBackground"));
  const pausedTooltip = app.statusBar.tooltip as MarkdownString;
  assert.match(pausedTooltip.value, /Paused/);
  assert.match(pausedTooltip.value, /\[Retry unfinished\]\(command:translationReview\.retry\)/);
  assert.deepEqual((pausedTooltip.isTrusted as { enabledCommands: string[] }).enabledCommands, [
    "translationReview.selectTargetLanguage",
    "translationReview.selectSource",
    "translationReview.disableAutomatic",
    "translationReview.retry",
  ]);

  // Editing a paused document resumes it at once, and the ready state returns after translation.
  release();
  app.edit(doc, "Fast");
  assert.equal(app.statusBar.text, "$(translation-review-mark) zh-CN · Google");
  assert.deepEqual(app.statusBar.backgroundColor, undefined);
  await app.settle();
  assert.equal(app.statusBar.text, "$(translation-review-mark) zh-CN · Google");

  // AI shows the AI source tag and the model name but never the API key.
  app.configure("apiKey", "sk-secret-do-not-leak");
  app.configure("source", "ai");
  assert.equal(app.statusBar.text, "$(translation-review-mark) zh-CN · AI");
  const aiTooltip = app.statusBar.tooltip as MarkdownString;
  assert.match(aiTooltip.value, /AI Provider \(gpt-6-luna\)/);
  assert.doesNotMatch(aiTooltip.value, /sk-secret-do-not-leak/);
  assert.match(aiTooltip.value, /\[AI Settings\]\(command:translationReview\.configure\)/);

  // Disabled keeps the static mark, labels the source Off, and offers Enable in the tooltip.
  await app.command("disableAutomatic");
  assert.equal(app.statusBar.text, "$(translation-review-mark) zh-CN · Off");
  assert.equal(app.statusBar.command, "translationReview.selectTargetLanguage");
  const disabledTooltip = app.statusBar.tooltip as MarkdownString;
  assert.match(disabledTooltip.value, /\[Enable\]\(command:translationReview\.translate\)/);
  assert.doesNotMatch(disabledTooltip.value, /command:translationReview\.retry/);

  // Broken settings show a warning that leads to Settings.
  app.configure("targetLanguage", 123);
  assert.equal(app.statusBar.text, "$(warning) Translation settings");
  assert.equal(app.statusBar.command, "translationReview.configure");
  assert.deepEqual(app.statusBar.backgroundColor, new ThemeColor("statusBarItem.warningBackground"));
});

test("the language picker groups current, common and all languages without duplicates and searches by code", async t => {
  const app = preview(t, false);
  app.setQuickPick((items, options) => {
    assert.equal(options.matchOnDescription, true);
    const separators = items.filter(item => item.kind === -1).map(item => item.label);
    assert.deepEqual(separators, ["Current", "Common", "All languages"]);
    const codes = items.filter(item => item.kind !== -1).map(item => item.code);
    assert.equal(codes[0], "zh-CN");
    assert.equal(new Set(codes).size, codes.length);
    return items.find(item => item.code === "ja");
  });
  await app.command("selectTargetLanguage");
  assert.equal(app.statusBar.text, "$(translation-review-mark) ja · Off");

  // Only AI offers a custom language.
  app.configure("source", "ai");
  app.setQuickPick(items => {
    const separators = items.filter(item => item.kind === -1).map(item => item.label);
    assert.deepEqual(separators, ["Current", "Common", "All languages", "Custom"]);
    return items.find(item => item.code === "__custom__");
  });
  app.setInputBox(() => "Classical Chinese");
  await app.command("selectTargetLanguage");
  assert.equal(app.statusBar.text, "$(translation-review-mark) Classical Chinese · Off");
});

test("switching to AI opens Settings only when its configuration is incomplete", async t => {
  const app = preview(t, false);
  app.setQuickPick(items => items.find(item => item.source === "ai"));

  // The default OpenAI endpoint without a key opens Settings.
  await app.command("selectSource");
  assert.deepEqual(app.openedSettings, ["translationReview"]);

  // With a key in place, switching from Google back to AI stays silent.
  app.configure("source", "google");
  app.configure("apiKey", "sk-ready");
  await app.command("selectSource");
  assert.deepEqual(app.openedSettings, ["translationReview"]);

  // A local service with a model and no key is also silent.
  app.configure("source", "google");
  app.configure("endpoint", "http://localhost:11434/v1/chat/completions");
  app.configure("apiKey", "");
  await app.command("selectSource");
  assert.deepEqual(app.openedSettings, ["translationReview"]);
});
