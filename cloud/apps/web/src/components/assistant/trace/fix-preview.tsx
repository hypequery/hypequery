"use client";

import { useCallback } from "react";
import { fixDiff, fixField, type Fix } from "@/lib/chat-record/fix";
import { useLoaded } from "@/lib/client/use-loaded";
import { draftJson } from "@/lib/semantic-draft/client/fetch";
import { cn } from "@/lib/utils";

const compact = new Intl.NumberFormat("en", { maximumFractionDigits: 2, notation: "compact" });

type Preview = { readonly before: number | null; readonly after: number | null };

/** What a fix changes, as added and removed lines. */
export function FixDiff({ fix }: { fix: Fix }) {
  const { context, lines } = fixDiff(fix);
  if (!lines.length) return null;
  return (
    <div className="rounded-md border border-border bg-bg-alt font-mono text-sm">
      <div className="border-b border-border px-2.5 py-1 text-muted-foreground">{context}</div>
      {lines.map((line) => (
        <div
          key={line}
          className={cn("px-2.5 py-1", line.startsWith("+") && "bg-success-soft text-success")}
        >
          {line}
        </div>
      ))}
    </div>
  );
}

/** The answer's number before and after a fix that names a field, run on Production. */
export function FixPreview({
  answerId,
  partId,
  fix,
}: {
  answerId: string;
  partId?: string | undefined;
  fix: Fix;
}) {
  if (!fixField(fix)) return null;
  const request = JSON.stringify({ answerId, partId, fix });
  // Keyed, so another fix never shows this one's numbers while its own load.
  return <PreviewNumbers key={request} request={request} />;
}

function PreviewNumbers({ request }: { request: string }) {
  const read = useCallback(
    () =>
      draftJson<{ preview?: Preview | null }>("/api/assistant/fixes/preview", {
        json: JSON.parse(request),
        fallback: "The preview could not be run.",
      }),
    [request],
  );
  const { data, error } = useLoaded(read);
  const { before = null, after = null } = data?.preview ?? {};
  return (
    <span data-slot="fix-preview" className="text-sm text-muted-foreground">
      Preview on Production{" "}
      {!data && !error ? (
        "…"
      ) : before !== null && after !== null ? (
        <>
          <span className="line-through">{compact.format(before)}</span> →{" "}
          <b className="text-foreground">{compact.format(after)}</b>
        </>
      ) : (
        "not available"
      )}
    </span>
  );
}
