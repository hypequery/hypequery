"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Input } from "@/components/ui/input";
import type { NumberCheck, NumberCheckTarget } from "@/lib/semantic-draft/checks/number-checks";
import { useAsyncAction } from "@/lib/client/use-async-action";
import { useLoaded } from "@/lib/client/use-loaded";
import { draftJson } from "@/lib/semantic-draft/client/fetch";
import type { DraftWorkingCopy } from "../use-draft-working-copy";

type Offered = NumberCheckTarget & { value: number };

const ENDPOINT = "/api/semantic-draft/number-checks";
const SAVE_FAILED = "Could not save your answer.";

const format = (value: number | null | undefined) =>
  value === null || value === undefined
    ? "no value"
    : value.toLocaleString("en-US", { maximumFractionDigits: 2 });

/**
 * Optional, before publishing: a few of the model's own numbers to confirm,
 * correct or skip. A wrong number runs the mismatch search, and any fix goes
 * through the assistant's normal proposal flow.
 */
export function NumberChecks({
  model,
  onFix,
}: {
  model: DraftWorkingCopy;
  onFix: (request: string) => Promise<boolean>;
}) {
  const state = model.state!;
  // Skipping several in a row must send the revision each reload returns.
  const latest = useRef(model);
  useEffect(() => {
    latest.current = model;
  });
  const draftId = state.deploymentDraftId;
  const [index, setIndex] = useState(0);
  const [wrong, setWrong] = useState(false);
  const [expected, setExpected] = useState("");
  const [result, setResult] = useState<NumberCheck | null>(null);
  const answering = useAsyncAction({ fallback: SAVE_FAILED });
  const { running: busy, error } = answering;
  // Optional: when the numbers can't be read, there is nothing to ask.
  const { data: offered } = useLoaded(
    useCallback(
      async () =>
        (
          await draftJson<{ checks?: Offered[] }>(ENDPOINT, {
            draftId,
            fallback: "Could not read the numbers.",
          })
        ).checks ?? [],
      [draftId],
    ),
  );

  if (!offered?.length || index >= offered.length) return null;
  const check = offered[index]!;

  const answer = <T,>(item: Offered, body: object, fallback: string) =>
    draftJson<T>(ENDPOINT, {
      draftId,
      json: { dataset: item.dataset, measure: item.measure, ...body },
      fallback,
    });
  /** The saved answer, or undefined when it couldn't be saved (`error` says why). */
  const record = (verdict: NumberCheck["verdict"], value?: number) =>
    answering.run(async () => {
      const saved = await answer<{ check: NumberCheck }>(
        check,
        {
          revision: state.revision,
          verdict,
          ...(value === undefined ? {} : { expected: value }),
        },
        SAVE_FAILED,
      );
      await model.reload();
      return saved.check;
    });
  const next = () => {
    setIndex(index + 1);
    setWrong(false);
    setExpected("");
    setResult(null);
  };
  const skipAll = () =>
    answering.run(async () => {
      let revision = latest.current.state!.revision;
      let at = index;
      try {
        for (; at < offered.length; at++) {
          // Each answer moves the revision on; the next one sends the one it returned.
          ({ revision } = await answer<{ revision: number }>(
            offered[at]!,
            { revision, verdict: "skipped" },
            "Could not skip these numbers.",
          ));
        }
      } finally {
        // Stops on the number that failed, so it isn't reported as skipped.
        setIndex(at);
        await latest.current.reload();
      }
    });
  const number = Number(expected.replace(/[,\s]/g, ""));
  const explained = result?.explanations?.[0];

  return (
    <section
      aria-label="Check a few numbers"
      className="space-y-3 rounded-xl border border-border bg-card p-4 text-base"
    >
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-semibold">Optional: check a few numbers before you publish</h2>
        <span className="shrink-0 text-base text-muted-foreground">
          {index + 1} of {offered.length}
        </span>
      </div>
      <p>
        Your model says <strong>{check.label}</strong> for <strong>{check.period}</strong> was{" "}
        <strong>{format(check.value)}</strong>.
      </p>
      {result ? (
        <div className="space-y-2">
          {explained ? (
            <p>
              It comes to {format(explained.value)} with{" "}
              <strong>{explained.changes.join(" and ")}</strong>, which matches your number.
            </p>
          ) : (
            <p>
              I couldn&apos;t explain the difference with the filters I tried. The assistant can
              look into how {check.label} is counted.
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              disabled={busy || model.busy}
              onClick={() =>
                void onFix(
                  explained
                    ? `For ${check.dataset}.${check.measure} in ${check.period}, I expected ${format(result.expected)}, not ${format(result.value)}. It matches with ${explained.changes.join(" and ")}. Propose that change.`
                    : `For ${check.dataset}.${check.measure} in ${check.period}, I expected ${format(result.expected)}, not ${format(result.value)}. Look into how it's counted and propose a fix.`,
                ).then(next)
              }
            >
              {explained ? "Ask the assistant to fix it" : "Ask the assistant to look into it"}
            </Button>
            <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={next}>
              Next
            </Button>
          </div>
        </div>
      ) : wrong ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={async (event) => {
            event.preventDefault();
            const saved = await record("wrong", number);
            if (saved) setResult(saved);
          }}
        >
          <Input
            aria-label="What should it be?"
            placeholder="What should it be?"
            inputMode="decimal"
            className="w-48"
            value={expected}
            onChange={(event) => setExpected(event.target.value)}
          />
          <Button
            type="submit"
            size="sm"
            loading={busy}
            loadingText="Looking for the difference…"
            disabled={!expected.trim() || !Number.isFinite(number)}
          >
            Check
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setWrong(false)}>
            Back
          </Button>
        </form>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            size="sm"
            disabled={busy}
            onClick={async () => {
              if (await record("confirmed")) next();
            }}
          >
            Looks right
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => setWrong(true)}
          >
            That&apos;s wrong
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={async () => {
              if (await record("skipped")) next();
            }}
          >
            Skip
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="ml-auto text-muted-foreground"
            disabled={busy}
            onClick={() => void skipAll()}
          >
            Skip all
          </Button>
        </div>
      )}
      {error ? <ErrorNotice message={error} /> : null}
    </section>
  );
}
