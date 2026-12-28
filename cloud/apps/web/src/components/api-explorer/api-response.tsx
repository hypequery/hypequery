import { RiTimerLine as Timer } from "@remixicon/react";
import { CopyableCodeBlock } from "@/components/ui/copyable-code-block";
import { cn } from "@/lib/utils";
import { CopyButton } from "@/components/ui/copy-button";

export type ExecutionResponse = {
  status: number;
  statusText: string;
  durationMs: number;
  body: string;
  contentType: string | null;
};

export function ApiResponse({ response }: { response: ExecutionResponse | null }) {
  return (
    <section className="mt-7 border-t border-border pt-5" aria-live="polite">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-lg font-semibold text-foreground">Response</h3>
        {response ? <CopyButton value={response.body} label="Copy" /> : null}
      </div>
      {response ? (
        <div className="mt-3">
          <div className="flex flex-wrap items-center gap-2 font-mono text-base">
            <span
              className={cn(
                "rounded px-1.5 py-1",
                response.status >= 200 && response.status < 300
                  ? "bg-success-soft text-success"
                  : "bg-destructive/10 text-destructive",
              )}
            >
              {response.status} {response.statusText}
            </span>
            <span className="inline-flex items-center gap-1 text-text-dim">
              <Timer className="size-3" />
              {response.durationMs} ms
            </span>
            {response.contentType ? (
              <span className="truncate text-text-dim">{response.contentType.split(";")[0]}</span>
            ) : null}
          </div>
          <CopyableCodeBlock
            label="Response body"
            code={response.body}
            className="mt-2"
            bodyClassName="max-h-[30rem]"
          />
        </div>
      ) : (
        <div className="mt-3 flex min-h-28 items-center justify-center rounded-md border border-dashed border-border px-4 text-center text-base text-text-dim">
          The status, timing and JSON response will appear here.
        </div>
      )}
    </section>
  );
}
