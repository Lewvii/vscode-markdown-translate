import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import test, { type TestContext } from "node:test";
import type { TranslationSegment } from "../src/segments";
import type { TranslationSettings } from "../src/translation";
import { translateSegments } from "../src/translationBatches";

const settings: TranslationSettings = { endpoint: "https://example.org/v1/chat/completions", model: "model", targetLanguage: "zh-CN" };
const segments: readonly TranslationSegment[] = ["one", "two", "three"].map(id => ({ id, text: `Source ${id}`, markers: [] }));
const content = JSON.stringify({ segments: [{ id: "one", text: '一 "引号" {括号} \\ 😀' }, { id: "two", text: "二" }, { id: "three", text: "三" }] });
const encoder = new TextEncoder();

function event(delta: Record<string, unknown>, finishReason: string | null = null): string {
  return `data: ${JSON.stringify({ choices: [{ index: 0, delta, finish_reason: finishReason }] })}\n\n`;
}

// Answers each request with a body that the test writes piece by piece.
function openStream(t: TestContext, contentType = "text/event-stream") {
  const bodies: ReadableStreamDefaultController<Uint8Array>[] = [];
  const payloads: { stream: boolean }[] = [];
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    payloads.push(JSON.parse(String(init.body)));
    return new Response(new ReadableStream<Uint8Array>({
      start(body) {
        bodies.push(body);
        init.signal?.addEventListener("abort", () => body.error(new Error("aborted")), { once: true });
      },
    }), { headers: { "Content-Type": contentType } });
  });
  return {
    payloads,
    async write(text: string) {
      bodies.at(-1)?.enqueue(encoder.encode(text));
      await setImmediate();
    },
    close() { bodies.at(-1)?.close(); },
  };
}

function translate(signal = new AbortController().signal) {
  const published: [string, string][] = [];
  const done = translateSegments(segments, settings, "", signal, batch => published.push(...batch));
  done.catch(() => {});
  return { published, done };
}

test("publishes each paragraph while the model is still writing the next one", async t => {
  const stream = openStream(t);
  const { published, done } = translate();
  await setImmediate();
  assert.equal(stream.payloads[0].stream, true);
  await stream.write(event({ role: "assistant", content: "" }));
  await stream.write(event({ content: '{"segments":[{"id":"one","text":"一' }));
  assert.deepEqual(published, []);
  await stream.write(event({ content: '"},{"id":"two",' }));
  assert.deepEqual(published, [["one", "一"]]);
  await stream.write(event({ content: '"text":"二"}' }));
  assert.deepEqual(published, [["one", "一"], ["two", "二"]]);
  await stream.write(event({ content: ',{"id":"three","text":"三"}]}' }) + event({}, "stop") + "data: [DONE]\n\n");
  stream.close();
  await done;
  assert.equal(published.length, 3);
});

for (const newline of ["\n", "\r\n"]) {
  test(`reads a stream split at every byte with ${JSON.stringify(newline)} line ends`, async t => {
    const text = [": keep-alive\n\n", event({ role: "assistant" }), ...Array.from(content, character => event({ content: character })), event({}, "stop"), 'data: {"choices":[],"usage":{"total_tokens":9}}\n\n', "data: [DONE]\n\n"].join("").replaceAll("\n", newline);
    t.mock.method(globalThis, "fetch", async () => new Response(new ReadableStream<Uint8Array>({
      start(body) {
        for (const byte of encoder.encode(text)) body.enqueue(new Uint8Array([byte]));
        body.close();
      },
    }), { headers: { "Content-Type": "text/event-stream" } }));
    const { published, done } = translate();
    await done;
    assert.deepEqual(published, [["one", '一 "引号" {括号} \\ 😀'], ["two", "二"], ["three", "三"]]);
  });
}

for (const [name, body, type] of [
  ["a complete reply to a stream request", JSON.stringify({ choices: [{ finish_reason: "stop", message: { role: "assistant", content } }] }), "application/json"],
  ["a stream labeled as plain text", event({ content }) + event({}, "stop"), "text/plain"],
  ["a stream without a final line break", event({ content }).trimEnd(), "text/event-stream"],
] as const) {
  test(`accepts ${name}`, async t => {
    t.mock.method(globalThis, "fetch", async () => new Response(body, { headers: { "Content-Type": type } }));
    const { published, done } = translate();
    await done;
    assert.deepEqual(published.map(([id]) => id), ["one", "two", "three"]);
  });
}

test("asks for complete replies once a service rejects streaming", async t => {
  const requests: boolean[] = [];
  t.mock.method(globalThis, "fetch", async (_url: URL, init: RequestInit) => {
    const { stream, messages } = JSON.parse(String(init.body));
    requests.push(stream);
    if (stream) return new Response(null, { status: 400 });
    const ids: { id: string }[] = JSON.parse(messages[1].content).segments;
    return Response.json({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify({ segments: ids.map(({ id }) => ({ id, text: "好" })) }) } }] });
  });
  const long = Array.from({ length: 6 }, (_, index) => ({ id: `${index}`, text: "word ".repeat(1_500), markers: [] }));
  const published: string[] = [];
  await translateSegments(long, settings, "", new AbortController().signal, batch => published.push(...batch.keys()));
  assert.deepEqual(published.sort(), ["0", "1", "2", "3", "4", "5"]);
  assert.equal(requests.filter(stream => !stream).length, 6);
  assert(requests.filter(stream => stream).length <= 3);
});

for (const [name, ending, error] of [
  ["is truncated", event({ content: ',{"id":"two","te' }) + event({}, "length"), /truncated/],
  ["is filtered", event({}, "content_filter"), /refused/],
  ["is refused", event({ refusal: "private reason" }), /refused/],
  ["ends early", "", /incompatible response format/],
  ["repeats an ID", event({ content: ',{"id":"one","text":"重复"}' }), /incompatible response format/],
  ["reports an error", 'data: {"error":{"message":"private detail"}}\n\n', /reported an error/],
  ["contains broken JSON", "data: {private\n\n", /valid JSON/],
] as const) {
  test(`keeps finished paragraphs when a stream ${name}`, async t => {
    const stream = openStream(t);
    const { published, done } = translate();
    await setImmediate();
    await stream.write(event({ content: '{"segments":[{"id":"one","text":"一"}' }));
    await stream.write(ending);
    try { stream.close(); } catch { /* The reader already cancelled the stream. */ }
    await assert.rejects(done, failure => {
      assert(failure instanceof Error);
      assert.match(failure.message, error);
      assert.doesNotMatch(failure.message, /private/);
      return true;
    });
    assert.deepEqual(published, [["one", "一"]]);
  });
}

test("rejects an empty reply", async t => {
  t.mock.method(globalThis, "fetch", async () => new Response(""));
  const { published, done } = translate();
  await assert.rejects(done, /incompatible response format/);
  assert.deepEqual(published, []);
});

test("times out only when a stream stops moving", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const stream = openStream(t);
  const { published, done } = translate();
  await setImmediate();
  for (const id of ["one", "two"]) {
    t.mock.timers.tick(80_000);
    await stream.write(event({ content: `${id === "one" ? '{"segments":[' : ","}{"id":"${id}","text":"好"}` }));
  }
  assert.deepEqual(published.map(([id]) => id), ["one", "two"]);
  t.mock.timers.tick(90_000);
  await assert.rejects(done, /timed out/);
});

test("cancelling a stream keeps finished paragraphs and ignores later data", async t => {
  const stream = openStream(t);
  const controller = new AbortController();
  const { published, done } = translate(controller.signal);
  await setImmediate();
  await stream.write(event({ content: '{"segments":[{"id":"one","text":"一"}' }));
  controller.abort();
  await assert.rejects(done, /cancel/i);
  assert.deepEqual(published, [["one", "一"]]);
});
