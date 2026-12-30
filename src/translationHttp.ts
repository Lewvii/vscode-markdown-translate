const IDLE_TIMEOUT = 90_000;

type HttpRequest = Pick<RequestInit, "method" | "headers" | "body">;

// Passes the response text on as it arrives. The timeout restarts with every piece of data, so a long reply can finish
// as long as it keeps moving.
// Callers only ever see local error messages, so notifications cannot expose the URL, the text or the response.
export async function requestText(
  url: URL,
  options: HttpRequest,
  signal: AbortSignal,
  httpError: (status: number) => Error,
  receive: (text: string) => void,
): Promise<void> {
  if (signal.aborted) throw new Error("Translation cancelled.");
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal.addEventListener("abort", cancel, { once: true });
  let timer = setTimeout(cancel, IDLE_TIMEOUT);
  let body: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    let response: Response;
    try {
      response = await fetch(url, { ...options, redirect: "manual", signal: controller.signal });
    } catch {
      throw new Error("Cannot connect to the translation service. Check the network, proxy, and endpoint URL.");
    }
    body = response.body?.getReader();
    // Redirects are never followed. A filtered redirect response reports status 0.
    if (!response.ok) throw httpError(response.type === "opaqueredirect" ? 302 : response.status);
    const decoder = new TextDecoder();
    while (body) {
      const { done, value } = await body.read().catch(() => {
        throw new Error("The connection to the translation service was lost. Try again manually later.");
      });
      if (done) break;
      clearTimeout(timer);
      timer = setTimeout(cancel, IDLE_TIMEOUT);
      receive(decoder.decode(value, { stream: true }));
    }
    receive(decoder.decode());
    controller.signal.throwIfAborted();
  } catch (error) {
    if (signal.aborted) throw new Error("Translation cancelled.");
    if (controller.signal.aborted) throw new Error("The translation request timed out. Try again manually later.");
    throw error;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
    void body?.cancel().catch(() => {});
  }
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("The translation service did not return valid JSON.");
  }
}

export async function requestJson(url: URL, options: HttpRequest, signal: AbortSignal, httpError: (status: number) => Error): Promise<unknown> {
  let body = "";
  await requestText(url, options, signal, httpError, text => { body += text; });
  return parseJson(body);
}
