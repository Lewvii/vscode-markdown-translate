import { preservesFormatting, type TranslationSegment } from "./segments";
import { parseJson } from "./translationHttp";
import { TranslationItemError, type Translations } from "./translationQueue";

const invalidReply = "The translation service returned an incompatible response format. A complete Chat Completions text response is required.";
const invalidSegments = "The translation service returned an incompatible response format. JSON containing every segment ID and a nonempty translation for each is required.";
const refused = "The translation service refused this document. No complete translation was produced.";
const empty = "The translation service returned an empty translation.";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

// Yields the source of each object in {"segments":[{...},{...}]} as soon as its closing brace arrives.
// Text around the outer object, such as a code fence, is ignored.
class SegmentScanner {
  private depth = 0;
  private quoted = false;
  private escaped = false;
  private entry = "";

  *push(text: string): Generator<string> {
    for (const character of text) {
      if (this.depth > 2 || (this.depth === 2 && character === "{")) this.entry += character;
      if (this.quoted) {
        if (this.escaped) this.escaped = false;
        else if (character === "\\") this.escaped = true;
        else if (character === '"') this.quoted = false;
      } else if (character === '"') {
        this.quoted = this.depth > 0;
      } else if (character === "{" || character === "[") {
        this.depth++;
      } else if ((character === "}" || character === "]") && this.depth > 0) {
        this.depth--;
        if (this.depth === 2 && this.entry) {
          yield this.entry;
          this.entry = "";
        }
      }
    }
  }
}

// Reads one Chat Completions reply and publishes each paragraph once it is complete and valid. The reply is a stream of
// server-sent events, or a single JSON object from services that ignore the stream option.
export class TranslationReply {
  private readonly requested: ReadonlyMap<string, TranslationSegment>;
  private readonly scanner = new SegmentScanner();
  private readonly seen = new Set<string>();
  private buffer = "";
  private streamed: boolean | undefined;
  private started = false;
  private hasText = false;
  private finishReason: unknown;
  private problem: string | undefined;

  constructor(batch: readonly TranslationSegment[], private readonly publish: (translations: Translations) => void) {
    this.requested = new Map(batch.map(segment => [segment.id, segment]));
  }

  receive(text: string): void {
    this.buffer += text;
    // Decide by content, because some services label a stream with another content type.
    this.streamed ??= this.buffer.trim() ? !/^\s*[{[]/.test(this.buffer) : undefined;
    if (!this.streamed) return;
    const lines = this.buffer.split(/\r\n|\r|\n/);
    this.buffer = lines.pop() ?? "";
    for (const line of lines) this.readEvent(line);
  }

  end(): void {
    if (this.streamed) this.readEvent(this.buffer);
    else if (this.buffer.trim()) this.readCompletion(parseJson(this.buffer), "message");
    if (!this.started) throw new Error(invalidReply);
    if (this.problem) throw new TranslationItemError(this.problem);
    if (this.seen.size === this.requested.size) return;
    if (this.finishReason === "length") throw new TranslationItemError("The translation was truncated. Shorten the document or adjust the service output limit, then try again.");
    if (this.finishReason === "content_filter") throw new TranslationItemError(refused);
    throw new TranslationItemError(this.hasText ? invalidSegments : empty);
  }

  private readEvent(line: string): void {
    if (!line.startsWith("data:")) return;
    const data = line.slice(5).trim();
    if (data && data !== "[DONE]") this.readCompletion(parseJson(data), "delta");
  }

  private readCompletion(value: unknown, field: "message" | "delta"): void {
    if (isObject(value) && value.error) throw new Error("The translation service reported an error. Try again manually later.");
    const choice: unknown = isObject(value) && Array.isArray(value.choices) ? value.choices[0] : undefined;
    // A stream may contain events without a choice, such as token usage.
    if (choice === undefined && field === "delta") return;
    if (!isObject(choice)) throw new Error(invalidReply);
    const part = choice[field] ?? (field === "delta" ? {} : undefined);
    if (!isObject(part)) throw new Error(invalidReply);
    if (part.refusal) throw new TranslationItemError(refused);
    if ((part.role && part.role !== "assistant") || (part.content != null && typeof part.content !== "string")
      || part.function_call != null || (part.tool_calls != null && (!Array.isArray(part.tool_calls) || part.tool_calls.length > 0))) {
      throw new Error(invalidReply);
    }
    this.started = true;
    this.finishReason = choice.finish_reason ?? this.finishReason;
    if (part.content) this.readText(part.content);
  }

  private readText(text: string): void {
    if (text.trim()) this.hasText = true;
    const translations = new Map<string, string>();
    let trusted = true;
    for (const source of this.scanner.push(text)) {
      trusted = this.readSegment(source, translations);
      if (!trusted) break;
    }
    if (translations.size) this.publish(translations);
    if (!trusted) throw new TranslationItemError(invalidSegments);
  }

  // Returns false for unknown or repeated IDs, because later translations may then belong to other paragraphs.
  private readSegment(source: string, translations: Map<string, string>): boolean {
    let entry: unknown;
    try {
      entry = JSON.parse(source);
    } catch {
      return false;
    }
    if (!isObject(entry) || typeof entry.id !== "string" || typeof entry.text !== "string") return false;
    const segment = this.requested.get(entry.id);
    if (!segment || this.seen.has(entry.id)) return false;
    this.seen.add(entry.id);
    if (!entry.text.trim()) this.problem ??= empty;
    else if (!preservesFormatting(segment.markers, entry.text, segment.pairs)) this.problem ??= "The translation service changed the formatting markers of a paragraph.";
    else translations.set(entry.id, entry.text);
    return true;
  }
}
