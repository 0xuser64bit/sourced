import type { ChatEvent } from "@sourced/shared";
import { toApiError } from "./api";

/**
 * Posts a question and yields the server-sent events of the answer as they arrive.
 * (EventSource can't POST or be aborted cleanly, so this reads the stream directly.)
 */
export async function* streamAnswer(
  conversationId: string,
  body: { content: string; documentIds?: string[] },
  signal: AbortSignal,
): AsyncGenerator<ChatEvent> {
  const res = await fetch(`/api/conversations/${conversationId}/messages`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json", accept: "text/event-stream" },
    body: JSON.stringify(body),
    signal,
  });
  if (!res.ok || !res.body) throw await toApiError(res);

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    let end: number;
    while ((end = buffer.indexOf("\n\n")) !== -1) {
      const frame = buffer.slice(0, end);
      buffer = buffer.slice(end + 2);
      const data = frame
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => line.slice(6))
        .join("\n");
      if (data) yield JSON.parse(data) as ChatEvent;
    }
  }
}
