import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { Paragraph } from "./paragraphs";

const MAX_ENTRIES = 5_000;
const SAVE_DELAY = 1_000;

export type CacheIdentity = { source: string; targetLanguage: string; endpoint?: string; model?: string };

// The key covers everything that changes the translation, so a different service, language or model never reuses it.
export function translationCacheKey(paragraph: Paragraph, identity: CacheIdentity): string {
  return createHash("sha256").update(JSON.stringify([
    identity.source,
    identity.targetLanguage,
    identity.endpoint ?? "",
    identity.model ?? "",
    paragraph.text,
    paragraph.markers,
    paragraph.pairs ?? [],
  ])).digest("hex");
}

// Keeps finished translations on disk so reopening a document or restarting VS Code shows them without new requests.
export class TranslationCache {
  private readonly entries = new Map<string, string>();
  private timer: NodeJS.Timeout | undefined;
  private readonly file: string | undefined;

  constructor(directory: string | undefined) {
    this.file = directory ? join(directory, "translations.json") : undefined;
    if (!this.file) return;
    try {
      const stored: unknown = JSON.parse(readFileSync(this.file, "utf8"));
      if (typeof stored === "object" && stored !== null && !Array.isArray(stored)) {
        for (const [key, value] of Object.entries(stored)) {
          if (typeof value === "string") this.entries.set(key, value);
        }
      }
    } catch {
      // A missing or unreadable cache starts empty.
    }
  }

  get(key: string): string | undefined {
    const translation = this.entries.get(key);
    if (translation !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, translation);
    }
    return translation;
  }

  set(key: string, translation: string): void {
    this.entries.delete(key);
    this.entries.set(key, translation);
    while (this.entries.size > MAX_ENTRIES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.save();
    }, SAVE_DELAY);
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.save();
    }
  }

  private save(): void {
    if (!this.file) return;
    try {
      mkdirSync(dirname(this.file), { recursive: true });
      writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.entries)));
    } catch {
      // A cache that cannot be written only costs a new request next time.
    }
  }
}
