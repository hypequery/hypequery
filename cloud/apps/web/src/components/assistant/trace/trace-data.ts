"use client";

import { useEffect, useState } from "react";
import type { AnswerReading } from "@hypequery/embed/internal/ui";
import type { StoredTurnRecord } from "@/lib/chat-record/model";
import { errorMessage } from "@/lib/client/error-message";
import { requestJson, RequestError } from "@/lib/client/fetch";

/** What the trace reads for one answer: its turn's record and the reading. */
export type TraceData = {
  readonly record: StoredTurnRecord;
  readonly editor: boolean;
  readonly reading: AnswerReading | null;
};

/** Codes that reading again won't change: another member's trace, or none at all. */
const FINAL = new Set(["trace-other-member", "trace-missing"]);

const FAILED = "The trace could not be read.";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The route's code for a failed read (`trace-not-saved`, …), when it gave one. */
function codeOf(failure: unknown) {
  const body = failure instanceof RequestError ? (failure.body as { code?: unknown } | null) : null;
  return typeof body?.code === "string" ? body.code : null;
}

/** An answer id (`run_query`'s tool_use id) or, for a turn with no answer, its record id. */
export async function readTrace(id: string, signal?: AbortSignal): Promise<TraceData> {
  const url = UUID.test(id)
    ? `/api/assistant/records/${encodeURIComponent(id)}`
    : `/api/assistant/answers/${encodeURIComponent(id)}/record`;
  const body = await requestJson<Partial<TraceData> & Pick<TraceData, "record">>(
    url,
    signal ? { signal } : {},
    { fallback: FAILED },
  );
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
          error: errorMessage(cause, FAILED),
          retryable: !FINAL.has(codeOf(cause) ?? ""),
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
