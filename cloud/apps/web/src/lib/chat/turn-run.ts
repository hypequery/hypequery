import { after } from "next/server";
import type { TurnEndReason } from "@hypequery/embed/internal/protocol";

import { CLAIM_CHECK_MS, isDeadline } from "./turn-limits";
import { resumeTurnBody, turnResponseBody, turnStreamId } from "./turn-stream";

/**
 * How a stored chat turn runs, for the app's assistant chats and the embedded
 * chat alike: supervised under its claim (`superviseTurn`), detached from the
 * connection that started it (`detachedTurnResponse`), and rejoinable while it
 * runs (`resumeTurnResponse`). What a turn stores, and what it says on
 * failure, stay with each surface.
 */

export const NDJSON_HEADERS = {
  "Content-Type": "application/x-ndjson",
  "Cache-Control": "no-store",
} as const;

/** A turn's last event, exactly once: how it ended as stored. */
export interface TurnEnd {
  readonly type: "end";
  readonly reason: TurnEndReason;
}

/** What a supervised turn's work is given. */
export interface TurnControl {
  /** Stop (the claim is gone) and the deadline, together: the work ends when it fires. */
  readonly signal: AbortSignal;
  /** Ends the turn as stopped, e.g. when a write finds the claim gone. */
  readonly stop: () => void;
  /** The turn is stored finished: it ends `done`, and isn't ended early. */
  readonly finish: () => void;
}

/**
 * Runs a turn's work under its claim. Every CLAIM_CHECK_MS it checks the turn
 * still holds the claim; once Stop (another request) has released it, the
 * work's signal fires. A turn that doesn't `finish` is ended early (`endEarly`,
 * told whether Stop already ended it). Then `end`, exactly once: `done`,
 * `stopped`, `timeout` (the deadline fired) or `error`. What the work throws
 * is re-thrown after `end`.
 */
export async function* superviseTurn<E>(input: {
  readonly holdsClaim: () => Promise<boolean>;
  /** Before the platform ends the request (`AbortSignal.timeout`). */
  readonly deadline?: AbortSignal;
  readonly run: (control: TurnControl) => AsyncIterable<E>;
  /** Stores what an unfinished turn did, or frees its claim; never throws. */
  readonly endEarly: (stopped: boolean) => Promise<void>;
}): AsyncGenerator<E | TurnEnd> {
  const stopped = new AbortController();
  const signal = input.deadline
    ? AbortSignal.any([input.deadline, stopped.signal])
    : stopped.signal;
  let finished = false;
  const watch = setInterval(() => {
    void input
      .holdsClaim()
      .then((held) => {
        if (!held) stopped.abort();
      })
      .catch(() => {});
  }, CLAIM_CHECK_MS);
  let thrown: { readonly error: unknown } | null = null;
  try {
    yield* input.run({
      signal,
      stop: () => stopped.abort(),
      finish: () => {
        finished = true;
      },
    });
  } catch (error) {
    thrown = { error };
  } finally {
    clearInterval(watch);
    if (!finished) await input.endEarly(stopped.signal.aborted);
  }
  yield {
    type: "end",
    reason: finished
      ? "done"
      : stopped.signal.aborted
        ? "stopped"
        : isDeadline(input.deadline)
          ? "timeout"
          : "error",
  };
  if (thrown) throw thrown.error;
}

/** Keeps the turn alive after the response ends; outside a request (tests) it just runs. */
function keepRunning(
  task: Promise<unknown>,
  schedule: ((task: Promise<unknown>) => void) | undefined,
) {
  try {
    (schedule ?? after)(task);
  } catch {
    // `after` needs a request scope; the task has already started and runs to its end.
  }
}

/**
 * The response for a turn that belongs to the server, not the connection: the
 * turn's events run to their end whether or not anyone listens, each written
 * as one JSON line to whoever does. With Redis the body is also published
 * under `streamId`, so a reload can rejoin it (`turnResponseBody`).
 */
export async function detachedTurnResponse(input: {
  readonly events: AsyncIterable<unknown>;
  readonly streamId: string;
  /** Keeps the run going after the response ends; Next's `after` by default. */
  readonly schedule?: (task: Promise<unknown>) => void;
  readonly turnBody?: typeof turnResponseBody;
  /** What the events throw; the stream then just closes. */
  readonly onError?: (error: unknown) => void;
}): Promise<Response> {
  let listener: ReadableStreamDefaultController<string> | null = null;
  const source = new ReadableStream<string>({
    start(controller) {
      listener = controller;
    },
    cancel() {
      listener = null;
    },
  });
  const forward = (chunk: string | null) => {
    try {
      if (chunk) listener?.enqueue(chunk);
      else listener?.close();
    } catch {
      listener = null;
    }
  };
  const run = (async () => {
    try {
      for await (const event of input.events) forward(`${JSON.stringify(event)}\n`);
    } catch (error) {
      (input.onError ?? ((cause) => console.error("Chat turn failed.", cause)))(error);
    } finally {
      forward(null);
    }
  })();
  keepRunning(run, input.schedule);
  const body = await (input.turnBody ?? turnResponseBody)(source, input.streamId);
  return new Response(body, { headers: NDJSON_HEADERS });
}

/**
 * Rejoins the turn running in `thread`: its events from the start, then live.
 * 204 when there's nothing to rejoin (none running, or no Redis): the chat
 * then follows the turn's stored checkpoints.
 */
export async function resumeTurnResponse(
  thread: { readonly id: string; readonly turnStartedAt?: Date | null } | null | undefined,
  resume: typeof resumeTurnBody = resumeTurnBody,
): Promise<Response> {
  const body =
    thread?.turnStartedAt && (await resume(turnStreamId(thread.id, thread.turnStartedAt)));
  if (!body) return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
  return new Response(body, { headers: NDJSON_HEADERS });
}
