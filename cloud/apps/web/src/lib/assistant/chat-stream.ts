import { ndjsonLines } from "@/lib/chat/transport";
import type { ChatEvent } from "./chat-types";

/** Consume shared NDJSON parsing while preserving cancellation when a callback fails. */
export async function readNdjson<T = ChatEvent>(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: T) => void,
) {
  for await (const event of ndjsonLines<T>(body)) onEvent(event);
}
