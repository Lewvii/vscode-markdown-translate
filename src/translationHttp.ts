// Callers only ever see local error messages, so notifications cannot expose the URL, the text or the response.
export async function requestJson(
  url: URL,
  options: Pick<RequestInit, "method" | "headers" | "body">,
  signal: AbortSignal,
  httpError: (status: number) => Error,
): Promise<unknown> {
  if (signal.aborted) throw new Error("Translation cancelled.");
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener("abort", cancel, { once: true });
  const timer = setTimeout(cancel, 90_000);
  try {
    let response: Response;
    try {
      response = await fetch(url, { ...options, redirect: "manual", signal: controller.signal });
    } catch {
      throw new Error("Cannot connect to the translation service. Check the network, proxy, and endpoint URL.");
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      // Redirects are never followed. A filtered redirect response reports status 0.
      throw httpError(response.type === "opaqueredirect" ? 302 : response.status);
    }
    let result: unknown;
    try {
      result = await response.json();
    } catch {
      throw new Error("The translation service did not return valid JSON.");
    }
    controller.signal.throwIfAborted();
    return result;
  } catch (error) {
    if (signal.aborted) throw new Error("Translation cancelled.");
    if (controller.signal.aborted) throw new Error("The translation request timed out. Try again manually later.");
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}
