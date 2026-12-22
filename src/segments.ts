export type TranslationSegment = { id: string; text: string; markers: readonly string[] };

export const markerPattern = /⟦(?:INLINE_CODE|FORMAT)_\d+⟧/g;

const singleMarker = new RegExp(`^${markerPattern.source}$`);

export function preservesFormatting(markers: readonly string[], text: string): boolean {
  if (!markers.length) return !/[⟦⟧]/.test(text);
  const actual = text.match(/⟦[^⟦⟧]*⟧|[⟦⟧]/g) ?? [];
  return actual.length === markers.length && actual.every((marker, index) => marker === markers[index]);
}

export function validateSegments(segments: readonly TranslationSegment[]): void {
  const ids = new Set<string>();
  for (const { id, text, markers } of segments) {
    if (!id.trim() || ids.has(id)) throw new Error("Translation segment IDs must be nonempty and unique.");
    ids.add(id);
    if (!text.trim()) throw new Error("The document is empty. There is nothing to translate.");
    if (/[\uD800-\uDFFF]/u.test(text)) throw new Error("The translation segment contains invalid Unicode text.");
    if (!preservesFormatting(markers, text) || new Set(markers).size !== markers.length
      || markers.some(marker => !singleMarker.test(marker))) {
      throw new Error("The translation segment has invalid formatting markers.");
    }
  }
}
