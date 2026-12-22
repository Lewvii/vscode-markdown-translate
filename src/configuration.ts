import * as vscode from "vscode";

import type { TranslationSettings } from "./translation";

type UserSettings = TranslationSettings & { automatic: boolean; source: string; apiKey: string };

type TranslationConfiguration =
  | { source: "google"; targetLanguage: string }
  | ({ source: "ai"; apiKey: string } & TranslationSettings);

export function userSetting<K extends keyof UserSettings>(key: K): UserSettings[K] {
  const setting = vscode.workspace.getConfiguration("translationReview").inspect<UserSettings[K]>(key);
  const value = setting?.globalValue ?? setting?.defaultValue;
  if (value === undefined || typeof value !== (key === "automatic" ? "boolean" : "string")) {
    throw new Error(`Check the translationReview.${key} user setting.`);
  }
  return value;
}

export function readSettings(): TranslationConfiguration {
  const source = userSetting("source");
  const targetLanguage = userSetting("targetLanguage").trim();
  if (source === "google") return { source, targetLanguage };
  if (source !== "ai") throw new Error("Select a valid translation source: AI Provider or Google Translate.");
  return {
    source,
    targetLanguage,
    endpoint: userSetting("endpoint"),
    model: userSetting("model"),
    apiKey: userSetting("apiKey").trim(),
  };
}
