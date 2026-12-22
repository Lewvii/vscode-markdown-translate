import { runTranslationQueue } from "./translationQueue";
import { prepareTranslation, type TranslationSegment, type TranslationSettings } from "./translation";

const MAX_BATCH_BYTES = 24_000;
const ENVELOPE_BYTES = Buffer.byteLength('{"segments":[]}', "utf8");

export async function translateSegments(
  segments: readonly TranslationSegment[],
  settings: TranslationSettings,
  apiKey: string,
  signal: AbortSignal,
  onBatch: (translations: ReadonlyMap<string, string>) => void,
): Promise<void> {
  if (signal.aborted) throw new Error("Translation cancelled.");
  if (!segments.length) return;
  const translateBatch = prepareTranslation(segments, settings, apiKey);
  const batches: TranslationSegment[][] = [];
  let batch: TranslationSegment[] = [];
  let bytes = ENVELOPE_BYTES;
  for (const segment of segments) {
    const segmentBytes = Buffer.byteLength(JSON.stringify({ id: segment.id, text: segment.text }), "utf8");
    if (batch.length > 0 && bytes + 1 + segmentBytes > MAX_BATCH_BYTES) {
      batches.push(batch);
      batch = [];
      bytes = ENVELOPE_BYTES;
    }
    bytes += (batch.length > 0 ? 1 : 0) + segmentBytes;
    batch.push(segment);
  }
  if (batch.length > 0) batches.push(batch);
  await runTranslationQueue(batches, signal, translateBatch, onBatch);
}
