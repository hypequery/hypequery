import { after } from "next/server";
import { createResumableStreamContext, type ResumableStreamContext } from "resumable-stream";

import { serverEnvironment } from "@/lib/config/server-environment";

let context: ResumableStreamContext | null | undefined;

/**
 * Resumable chat turn streams (stage 2 of server-owned turns): a turn's NDJSON
 * events go through Redis pub/sub, so a reload, or a remount in an embedding
 * app, replays the turn from its start and then follows it live. Null without
 * Redis (REDIS_URL): a reload then follows the turn through its stored
 * checkpoints instead.
 */
export function turnStreams(): ResumableStreamContext | null {
  if (context === undefined)
    context = configuredRedis()
      ? createResumableStreamContext({ waitUntil: after, keyPrefix: "hq-chat-turn" })
      : null;
  return context;
}

/** Whether Redis is configured; an environment that can't be read (e.g. in tests) has none. */
function configuredRedis() {
  try {
    return Boolean(serverEnvironment().redisUrl);
  } catch {
    return false;
  }
}

/** One stream per turn: the thread and the time its turn claimed it. */
export const turnStreamId = (threadId: string, claim: Date) => `${threadId}:${claim.getTime()}`;

/**
 * The turn's events as the response body: through a resumable stream when Redis
 * is configured, so others can follow it, or straight from the turn otherwise.
 * A Redis failure never fails the turn: it streams directly, or (if Redis
 * failed after taking the stream) the turn still runs and stores itself.
 */
export async function turnResponseBody(
  source: ReadableStream<string>,
  streamId: string,
): Promise<ReadableStream<Uint8Array>> {
  const streams = turnStreams();
  if (streams) {
    try {
      const stream = await streams.createNewResumableStream(streamId, () => source);
      if (stream) return stream.pipeThrough(new TextEncoderStream());
    } catch (error) {
      console.error("Resumable chat stream unavailable; streaming directly.", error);
    }
  }
  // Redis may have taken the stream before failing: the member then reloads to follow the turn.
  if (source.locked) return new ReadableStream<Uint8Array>({ start: (c) => c.close() });
  return source.pipeThrough(new TextEncoderStream());
}

/**
 * The running turn's events from its start, then live; null when the stream is
 * done, expired or never existed (no Redis, or a turn from before it).
 */
export async function resumeTurnBody(streamId: string) {
  const streams = turnStreams();
  if (!streams) return null;
  try {
    const stream = await streams.resumeExistingStream(streamId);
    return stream ? stream.pipeThrough(new TextEncoderStream()) : null;
  } catch (error) {
    console.error("Resuming a chat stream failed.", error);
    return null;
  }
}
