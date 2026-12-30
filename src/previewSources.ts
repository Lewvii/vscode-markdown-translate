import * as vscode from "vscode";

import type { Paragraph } from "./paragraphs";

export type Snapshot = {
  readonly version: number;
  readonly paragraphs: readonly Paragraph[];
  readonly translations: Map<string, string>;
  status: "ready" | "paused" | "complete";
};

function sameContent(a: Paragraph, b: Paragraph): boolean {
  return a.text === b.text && a.formatting === b.formatting;
}

// Line numbers change with edits. Reuse a translation at a new position only if the paragraph is unique before and
// after, so that repeated paragraphs never swap their translations.
function uniqueParagraphs(paragraphs: readonly Paragraph[]) {
  const unique = new Map<string, Paragraph | undefined>();
  for (const paragraph of paragraphs) {
    unique.set(paragraph.text, unique.has(paragraph.text) ? undefined : paragraph);
  }
  return unique;
}

function reuseTranslations(previous: Snapshot | undefined, paragraphs: readonly Paragraph[]): Map<string, string> {
  const translations = new Map<string, string>();
  if (!previous?.translations.size) return translations;
  const before = uniqueParagraphs(previous.paragraphs);
  const after = uniqueParagraphs(paragraphs);
  for (const paragraph of paragraphs) {
    const original = before.get(paragraph.text);
    if (!original || !after.get(paragraph.text) || !sameContent(original, paragraph)) continue;
    const translation = previous.translations.get(original.id);
    if (translation !== undefined) translations.set(paragraph.id, translation);
  }
  return translations;
}

export class PreviewSources {
  private readonly snapshots = new Map<vscode.TextDocument, Snapshot>();
  private readonly rendered = new vscode.EventEmitter<vscode.TextDocument>();

  capture(document: vscode.TextDocument, paragraphs: readonly Paragraph[]): Snapshot {
    const previous = this.snapshots.get(document);
    if (previous?.version === document.version && previous.paragraphs.length === paragraphs.length
      && previous.paragraphs.every((item, index) => item.id === paragraphs[index].id && sameContent(item, paragraphs[index]))) {
      return previous;
    }

    const snapshot: Snapshot = {
      version: document.version,
      paragraphs,
      translations: reuseTranslations(previous, paragraphs),
      status: "ready",
    };
    this.snapshots.set(document, snapshot);
    this.rendered.fire(document);
    return snapshot;
  }

  current(document: vscode.TextDocument): Snapshot | undefined {
    const source = this.snapshots.get(document);
    return source?.version === document.version ? source : undefined;
  }

  async read(document: vscode.TextDocument, signal: AbortSignal): Promise<Snapshot | undefined> {
    const existing = this.current(document);
    if (existing || signal.aborted) return existing;
    return new Promise((resolve, reject) => {
      const finish = (source?: Snapshot, error?: Error): void => {
        clearTimeout(timer);
        listener.dispose();
        signal.removeEventListener("abort", cancel);
        if (error) reject(error);
        else resolve(source);
      };
      const cancel = () => finish();
      const listener = this.rendered.event(rendered => {
        if (rendered === document) finish(this.current(document));
      });
      const timer = setTimeout(() => finish(undefined, new Error("The Markdown preview is not ready. Wait for it to load, then retry translation.")), 5_000);
      signal.addEventListener("abort", cancel, { once: true });
      void vscode.commands.executeCommand("markdown.preview.refresh").then(undefined, () => {
        finish(undefined, new Error("Could not refresh the built-in Markdown preview. Reopen it and try again."));
      });
    });
  }

  forget(document: vscode.TextDocument) {
    this.snapshots.delete(document);
  }

  clear() {
    this.snapshots.clear();
  }

  dispose() {
    this.clear();
    this.rendered.dispose();
  }
}
