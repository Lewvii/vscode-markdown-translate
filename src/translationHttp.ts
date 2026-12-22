// 只向调用方返回本地错误信息，避免在通知中包含请求地址、正文或服务端响应。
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
      response = await fetch(url, { ...options, redirect: "error", signal: controller.signal });
    } catch {
      throw new Error("Cannot connect to the translation service. Check the network, endpoint URL, and service status. Redirects are not allowed.");
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw httpError(response.status);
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
