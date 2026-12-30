export type Translations = ReadonlyMap<string, string>;
const MAX_CONCURRENCY = 3;
const MAX_ITEM_FAILURES = 3;

// An error limited to one item, such as a translation that lost a marker. Other items can continue.
export class TranslationItemError extends Error {}

// Item errors stop the queue only when they reach the limit. Any other error or a cancellation stops it at once.
// Requests in flight are drained first, and their abort errors never replace the original one.
export async function runTranslationQueue<T>(
  items: readonly T[],
  signal: AbortSignal,
  translate: (item: T, signal: AbortSignal, publish: (translations: Translations) => void) => Promise<void>,
  publish: (translations: Translations) => void,
): Promise<void> {
  if (signal.aborted) throw new Error("Translation cancelled.");
  const controller = new AbortController();
  const queue = items.values();
  const itemErrors: TranslationItemError[] = [];
  let failure: { error: unknown } | undefined;
  function stop(error: unknown) {
    if (failure) return;
    failure = { error };
    controller.abort();
  }
  // An item can publish several times while it is still being translated.
  function publishCurrent(translations: Translations) {
    if (controller.signal.aborted) return;
    try {
      publish(translations);
    } catch (error) {
      stop(error);
      throw error;
    }
  }
  async function worker() {
    while (!controller.signal.aborted) {
      const next = queue.next();
      if (next.done) return;
      try {
        await translate(next.value, controller.signal, publishCurrent);
      } catch (error) {
        if (!(error instanceof TranslationItemError)) stop(error);
        else if (itemErrors.push(error) >= MAX_ITEM_FAILURES) stop(itemErrors[0]);
      }
    }
  }
  const cancel = () => stop(new Error("Translation cancelled."));
  signal.addEventListener("abort", cancel, { once: true });
  try {
    await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENCY, items.length) }, worker));
    if (failure) throw failure.error;
    if (itemErrors.length) throw itemErrors[0];
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
