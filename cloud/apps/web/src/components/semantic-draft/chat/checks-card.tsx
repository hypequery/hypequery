"use client";

import Link from "next/link";
import { RiSparklingLine as Sparkles } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { FailingChecksList } from "../checks/failing-checks";
import type { DraftWorkingCopy } from "../use-draft-working-copy";

/** Shown when staging's checks fail, with the failing gates and Fix with AI. */
export function ChecksCard({
  model,
  onFixWithAI,
}: {
  model: DraftWorkingCopy;
  onFixWithAI: () => void;
}) {
  const failing = (model.checked?.gates ?? []).filter((gate) => !gate.ok);
  if (!model.publishError && !failing.length) return null;
  // A connection failure: the fix is the connection, not the model, so no Fix with AI.
  if (!model.publishError && failing.every((gate) => gate.unreachable))
    return (
      <div className="flex flex-col gap-1.5 text-base">
        <ErrorNotice message="Couldn't reach ClickHouse." onRetry={() => void model.runChecks()} />
        <p className="pl-6 text-muted-foreground">
          {failing[0]?.issues[0]?.message.replace(/^ClickHouse: /, "")} Checks can&apos;t run until
          the connection works. A ClickHouse Cloud service that was idle can take up to a minute to
          wake; checks try again automatically. If it keeps failing, check the connection.
        </p>
        <div className="pl-4">
          <Button asChild variant="ghost" size="sm">
            <Link href="/settings/clickhouse">Connection settings</Link>
          </Button>
        </div>
      </div>
    );
  return (
    <div
      role="alert"
      className="flex flex-col gap-2 rounded-xl border border-destructive/30 bg-card px-3.5 py-3 text-base"
    >
      <p className="font-medium">{model.publishError ?? "Some checks are not passing yet."}</p>
      {failing.length ? <FailingChecksList gates={failing} contract={model.state?.draft} /> : null}
      {failing.some((gate) => gate.accessDenied) ? (
        <p className="text-muted-foreground">
          ClickHouse refused this user access to a table. Grant it SELECT on the tables the model
          uses, then try again.
        </p>
      ) : null}
      <div className="flex gap-2">
        {!failing.length ? null : failing.every((gate) => gate.accessDenied) ? (
          <Button asChild variant="outline" size="sm">
            <Link href="/settings/clickhouse">Connection settings</Link>
          </Button>
        ) : (
          <Button type="button" variant="outline" size="sm" onClick={onFixWithAI}>
            <Sparkles />
            Fix with AI
          </Button>
        )}
        {model.publishError ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => model.setPublishError(null)}
          >
            Dismiss
          </Button>
        ) : null}
      </div>
    </div>
  );
}
