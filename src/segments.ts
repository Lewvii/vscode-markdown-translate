export type MarkerPair = readonly [open: string, close: string];

// pairs lists the markers that open and close emphasis or links. Without it the structure is unknown, and a translation
// must keep the original marker order.
export type TranslationSegment = { id: string; text: string; markers: readonly string[]; pairs?: readonly MarkerPair[] };

export const markerPattern = /⟦(?:INLINE_CODE|FORMAT)_\d+⟧/g;

const singleMarker = new RegExp(`^${markerPattern.source}$`);

// Maps each marker to the innermost pair around it. Returns undefined if pairs cross or stay open.
function markerParents(markers: readonly string[], pairs: readonly MarkerPair[]): Map<string, string | undefined> | undefined {
  const opens = new Set(pairs.map(([open]) => open));
  const openByClose = new Map(pairs.map(([open, close]) => [close, open]));
  const parents = new Map<string, string | undefined>();
  const stack: string[] = [];
  for (const marker of markers) {
    if (openByClose.has(marker) && stack.pop() !== openByClose.get(marker)) return undefined;
    parents.set(marker, stack.at(-1));
    if (opens.has(marker)) stack.push(marker);
  }
  return stack.length ? undefined : parents;
}

// Word order differs between languages. Markers of a known structure may move, but each must appear exactly once and
// stay inside the same pair.
export function preservesFormatting(markers: readonly string[], text: string, pairs?: readonly MarkerPair[]): boolean {
  if (!markers.length) return !/[⟦⟧]/.test(text);
  const actual = text.match(/⟦[^⟦⟧]*⟧|[⟦⟧]/g) ?? [];
  if (actual.length !== markers.length) return false;
  if (!pairs) return actual.every((marker, index) => marker === markers[index]);
  const expected = markerParents(markers, pairs);
  const found = markerParents(actual, pairs);
  return !!expected && !!found && markers.every(marker => found.has(marker) && found.get(marker) === expected.get(marker));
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
