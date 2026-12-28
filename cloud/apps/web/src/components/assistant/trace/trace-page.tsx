"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { TraceView, traceHref } from "./trace-view";

/** `/chat/trace/[answerId]`: the trace alone, full width, with a way back to its chat. */
export function TracePage({ answerId }: { answerId: string }) {
  const router = useRouter();
  const [selected, setSelected] = useState<string | undefined>(undefined);
  return (
    <div className="mx-auto flex min-h-0 w-full max-w-[1100px] flex-1 flex-col">
      <TraceView
        answerId={answerId}
        selected={selected}
        onSelect={setSelected}
        onAnswer={(next) => router.push(traceHref(next))}
        backToChat
      />
    </div>
  );
}
