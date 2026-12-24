"use client";

import { useEffect, useState } from "react";
import type { AnswerReading } from "@hypequery/embed/internal/ui";
import type { StoredTurnRecord } from "@/lib/chat-record/model";
import { draftFetch, errorOf } from "@/lib/semantic-draft/client/fetch";

/** What the trace reads for one answer: its turn's record and the reading. */
export type TraceData = {
  readonly record: StoredTurnRecord;
  readonly editor: boolean;
  readonly reading: AnswerReading | null;
};

/** A failed read, with the route's code when it gave one (`trace-not-saved`, …). */
export class TraceReadError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
  ) {
    super(message);
    this.name = "TraceReadError";
  }
}

/** Codes that reading again won't change: another member's trace, or none at all. */
const FINAL = new Set(["trace-other-member", "trace-missing"]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function codeOf(response: Response) {
  try {
    const body = (await response.clone().json()) as { code?: unknown };
    return typeof body.code === "string" ? body.code : null;
  } catch {
    return null;
  }
}

/** An answer id (`run_query`'s tool_use id) or, for a turn with no answer, its record id. */
export async function readTrace(id: string, signal?: AbortSignal): Promise<TraceData> {
  const url = UUID.test(id)
    ? `/api/assistant/records/${encodeURIComponent(id)}`
    : `/api/assistant/answers/${encodeURIComponent(id)}/record`;
  const response = await draftFetch(null, url, signal ? { signal } : {});
  if (!response.ok) {
    const code = await codeOf(response);
    throw new TraceReadError(await errorOf(response, "The trace could not be read."), code);
  }
  const body = (await response.json()) as Partial<TraceData> & { record: StoredTurnRecord };
  return {
    record: body.record,
    editor: Boolean(body.editor),
    reading: body.reading ?? null,
  };
}

/** The trace for `id`, re-read when `version` changes (a fix staged, an event recorded). */
export function useTrace(id: string, version = 0) {
  const [state, setState] = useState<{
    readonly of: string;
    readonly version: number;
    readonly data?: TraceData;
    readonly error?: string;
    readonly retryable?: boolean;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    readTrace(id, controller.signal).then(
      (data) => setState({ of: id, version, data }),
      (cause: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          of: id,
          version,
          error: cause instanceof Error ? cause.message : "The trace could not be read.",
          retryable: !(cause instanceof TraceReadError && cause.code && FINAL.has(cause.code)),
        });
      },
    );
    return () => controller.abort();
  }, [id, version]);
  const current = state?.of === id ? state : null;
  return {
    data: current?.data ?? null,
    error: current?.error ?? null,
    /** Whether reading again could find it: a trace still being saved, a failed request. */
    retryable: current?.retryable ?? false,
    loading: current === null || current.version !== version,
  };
}
