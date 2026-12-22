type Translations = ReadonlyMap<string, string>;
const MAX_CONCURRENCY = 3;

// 首次失败或取消后停止派发，等待在途请求退出。后续的取消异常不能覆盖最初的错误。
export async function runTranslationQueue<T>(
  items: readonly T[],
  signal: AbortSignal,
  translate: (item: T, signal: AbortSignal) => Promise<Translations>,
  publish: (translations: Translations) => void,
): Promise<void> {
  if (signal.aborted) throw new Error("Translation cancelled.");
  const controller = new AbortController();
  const queue = items.values();
  let failure: { error: unknown } | undefined;
  function stop(error: unknown) {
    if (failure) return;
    failure = { error };
    controller.abort();
  }
  async function worker() {
    try {
      while (!controller.signal.aborted) {
        const next = queue.next();
        if (next.done) return;
        const translations = await translate(next.value, controller.signal);
        if (!controller.signal.aborted) publish(translations);
      }
    } catch (error) {
      stop(error);
    }
  }
  const cancel = () => stop(new Error("Translation cancelled."));
  signal.addEventListener("abort", cancel, { once: true });
  try {
    await Promise.all(Array.from({ length: Math.min(MAX_CONCURRENCY, items.length) }, worker));
    if (failure) throw failure.error;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
