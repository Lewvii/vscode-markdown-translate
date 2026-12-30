type Translations = ReadonlyMap<string, string>;
const MAX_CONCURRENCY = 3;
const MAX_ITEM_FAILURES = 3;

// An error limited to one item, such as a translation that lost a marker. Other items can continue.
// completed holds the parts of the item that are still valid.
export class TranslationItemError extends Error {
  constructor(message: string, readonly completed: Translations = new Map()) {
    super(message);
  }
}

// Item errors stop the queue only when they reach the limit. Any other error or a cancellation stops it at once.
// Requests in flight are drained first, and their abort errors never replace the original one.
export async function runTranslationQueue<T>(
  items: readonly T[],
  signal: AbortSignal,
  translate: (item: T, signal: AbortSignal) => Promise<Translations>,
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
  async function worker() {
    while (!controller.signal.aborted) {
      const next = queue.next();
      if (next.done) return;
      try {
        const translations = await translate(next.value, controller.signal).catch((error: unknown) => {
          if (!(error instanceof TranslationItemError)) throw error;
          itemErrors.push(error);
          return error.completed;
        });
        if (translations.size && !controller.signal.aborted) publish(translations);
        if (itemErrors.length >= MAX_ITEM_FAILURES) stop(itemErrors[0]);
      } catch (error) {
        stop(error);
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
