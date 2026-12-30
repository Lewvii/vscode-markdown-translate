import { setTimeout as delay } from "node:timers/promises";
import { markerPattern, preservesFormatting, validateSegments, type TranslationSegment } from "./segments";
import { requestJson } from "./translationHttp";
import { resolveTargetLanguage } from "./translationLanguages";
import { runTranslationQueue, TranslationItemError } from "./translationQueue";

const MAX_CHUNK_BYTES = 1_500;
const RETRY_DELAY = 300;
const localPart = new RegExp(`${markerPattern.source}|[^\\S ]+| {2,}`, "g");

function* chunks(text: string): Generator<string> {
  let start = 0;
  let end = 0;
  let bytes = 0;
  let boundary = 0;
  for (const character of text) {
    const size = Buffer.byteLength(character, "utf8");
    while (bytes + size > MAX_CHUNK_BYTES) {
      const split = boundary > start ? boundary : end;
      yield text.slice(start, split);
      start = split;
      bytes = Buffer.byteLength(text.slice(start, end), "utf8");
    }
    end += character.length;
    bytes += size;
    if (/\s/u.test(character)) boundary = end;
  }
  if (start < text.length) yield text.slice(start);
}

function parseTranslation(value: unknown): string {
  if (!Array.isArray(value) || !Array.isArray(value[0]) || value[0].length === 0) {
    throw new TranslationItemError("The free translation service returned an incompatible response format.");
  }
  const sentences: unknown[] = value[0];
  const translated: string[] = [];
  for (const sentence of sentences) {
    if (!Array.isArray(sentence) || typeof sentence[0] !== "string" || !sentence[0].trim()) {
      throw new TranslationItemError("The free translation service returned an invalid or empty translation.");
    }
    translated.push(sentence[0]);
  }
  const text = translated.join("").trim();
  if (/[⟦⟧]/.test(text)) throw new TranslationItemError("The free translation service returned unexpected formatting markers.");
  return text;
}

// Google sometimes fails a single request and accepts the same text a moment later.
class TemporaryError extends TranslationItemError {}

function httpError(status: number): Error {
  if (status === 429) return new Error("The free translation service rate limit was exceeded. Try again manually later.");
  if (status === 401 || status === 403) return new Error("Access to the free translation service was denied. Try again manually later.");
  if (status >= 300 && status < 400) return new Error("Google redirected the request instead of translating it. It may be blocking this network or proxy. Try again later or use another network.");
  const message = `The free translation service returned HTTP ${status}. Try again manually later.`;
  return status >= 500 ? new TemporaryError(message) : new Error(message);
}

async function requestTranslation(text: string, language: string, signal: AbortSignal): Promise<string> {
  const url = new URL("https://translate.googleapis.com/translate_a/single");
  url.search = new URLSearchParams({ client: "gtx", sl: "auto", tl: language, dt: "t", q: text }).toString();
  const request = () => requestJson(url, { method: "GET" }, signal, httpError);
  return parseTranslation(await request().catch(async (error: unknown) => {
    if (!(error instanceof TemporaryError)) throw error;
    await delay(RETRY_DELAY, undefined, { signal });
    return request();
  }));
}

const emptyPair = /<b(\d+)>\s*<\/b\1>/;

// Google keeps tag-like placeholders intact and still translates the words between them.
// Returns undefined if the paragraph has a single run of text, contains angle brackets or whitespace that must survive,
// or does not fit in one request.
function encodeMarkers({ text, markers, pairs }: TranslationSegment) {
  if (!pairs || text.split(markerPattern).filter(prose => prose.trim()).length < 2) return undefined;
  if (/[<>]|[^\S ]| {2,}/.test(text)) return undefined;
  const tags = new Map(markers.map((marker, index) => [marker, `<c${index}/>`]));
  pairs.forEach(([open, close], index) => tags.set(open, `<b${index}>`).set(close, `</b${index}>`));
  const encoded = text.replace(markerPattern, marker => tags.get(marker) ?? marker);
  if (Buffer.byteLength(encoded, "utf8") > MAX_CHUNK_BYTES || emptyPair.test(encoded)) return undefined;
  return { encoded, markersByTag: new Map(Array.from(tags, ([marker, tag]) => [tag, marker])) };
}

// Sends the whole paragraph to keep its context. Returns undefined if the reply is invalid or its markers cannot be
// restored, and the caller then translates the text between the markers piece by piece.
async function translateWhole(segment: TranslationSegment, language: string, signal: AbortSignal): Promise<string | undefined> {
  const request = encodeMarkers(segment);
  if (!request) return undefined;
  let response: string;
  try {
    response = await requestTranslation(request.encoded, language, signal);
  } catch (error) {
    if (error instanceof TranslationItemError && !(error instanceof TemporaryError)) return undefined;
    throw error;
  }
  response = response.replace(/<[^<>]*>/g, tag => tag.replace(/\s+/g, "").toLowerCase());
  if (emptyPair.test(response)) return undefined;
  const translation = response.replace(/<[^<>]*>/g, tag => request.markersByTag.get(tag) ?? tag);
  return !/[<>]/.test(translation) && preservesFormatting(segment.markers, translation, segment.pairs) ? translation : undefined;
}

async function translateProse(text: string, language: string, signal: AbortSignal): Promise<string> {
  let result = "";
  for (const chunk of chunks(text)) {
    const prose = chunk.trim();
    if (!prose) {
      result += chunk;
      continue;
    }
    const leading = chunk.slice(0, chunk.length - chunk.trimStart().length);
    const trailing = chunk.slice(chunk.trimEnd().length);
    result += leading + await requestTranslation(prose, language, signal) + trailing;
  }
  return result;
}

async function translateText(text: string, language: string, signal: AbortSignal): Promise<string> {
  let result = "";
  let start = 0;
  for (const match of text.matchAll(localPart)) {
    if (match.index > start) result += await translateProse(text.slice(start, match.index), language, signal);
    result += match[0];
    start = match.index + match[0].length;
  }
  if (start < text.length) result += await translateProse(text.slice(start), language, signal);
  return result;
}

export async function translateFreeSegments(
  segments: readonly TranslationSegment[],
  targetLanguage: string,
  signal: AbortSignal,
  onBatch: (translations: ReadonlyMap<string, string>) => void,
): Promise<void> {
  if (signal.aborted) throw new Error("Translation cancelled.");
  if (segments.length === 0) return;
  const language = resolveTargetLanguage(targetLanguage);
  if (!language) throw new Error("Free translation does not support this target language. Choose a language from the list or switch to AI translation.");
  validateSegments(segments);
  await runTranslationQueue(segments, signal, async (segment, workerSignal, publish) => {
    const translation = await translateWhole(segment, language.code, workerSignal)
      ?? await translateText(segment.text, language.code, workerSignal);
    publish(new Map([[segment.id, translation]]));
  }, onBatch);
}
