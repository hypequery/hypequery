"use client";

import { useState, type FormEvent } from "react";
import { RiChatSmile2Line as FeedbackIcon, RiCheckLine as Check } from "@remixicon/react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { ErrorNotice } from "@/components/ui/error-notice";
import { Checkbox } from "@/components/ui/checkbox";
import { Field } from "@/components/ui/field";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { requestJson, withJson } from "@/lib/client/fetch";
import { useAsyncAction } from "@/lib/client/use-async-action";
import type { FeedbackKind } from "@/lib/agent-feedback/input";

const KINDS: readonly { value: FeedbackKind; label: string }[] = [
  { value: "bug", label: "Bug" },
  { value: "confusing", label: "Something confusing" },
  { value: "missing", label: "Missing feature" },
  { value: "other", label: "Other" },
];

function viewport(): "small" | "medium" | "large" {
  if (window.innerWidth < 640) return "small";
  if (window.innerWidth < 1024) return "medium";
  return "large";
}

/**
 * Always-available beta feedback, mounted only inside the signed-in app's shell.
 * The shell mounts it twice and shows one at a time: an icon in the header
 * below `xl`, and from `xl` a labelled pill fixed to the corner of the window.
 * The pill can't live in the header: the header's `backdrop-blur` makes it the
 * containing block for fixed descendants, so the pill would sit on the header.
 */
export function FeedbackButton({ placement = "header" }: { placement?: "header" | "floating" }) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<FeedbackKind>("bug");
  const [summary, setSummary] = useState("");
  const [details, setDetails] = useState("");
  const [blocked, setBlocked] = useState(false);
  const sending = useAsyncAction({ fallback: "Could not send feedback." });
  const [receipt, setReceipt] = useState<string | null>(null);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void sending.run(async () => {
      const { id } = await requestJson<{ id: string }>(
        "/api/feedback",
        withJson("POST", {
          kind,
          summary,
          ...(details.trim() ? { details } : {}),
          blocked,
          context: { viewport: viewport() },
        }),
      );
      setReceipt(id);
    });
  }

  function onOpenChange(next: boolean) {
    // Closing mid-send would show this report's receipt or error on the next open.
    if (!next && sending.running) return;
    setOpen(next);
    if (next) return;
    sending.reset();
    setReceipt(null);
    setSummary("");
    setDetails("");
    setBlocked(false);
    setKind("bug");
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          tooltip="Feedback"
          data-slot={`feedback-${placement}`}
          className={
            placement === "floating"
              ? "fixed right-4 bottom-4 z-40 hidden h-8 gap-1.5 border-border-strong bg-bg/95 px-3 backdrop-blur xl:inline-flex"
              : "size-8 border-border-strong px-0 xl:hidden"
          }
        >
          <FeedbackIcon aria-hidden className="size-4" />
          <span className={placement === "floating" ? undefined : "sr-only"}>Feedback</span>
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md">
        {receipt ? (
          <div className="py-4 text-center" role="status">
            <span className="mx-auto flex size-9 items-center justify-center rounded-full bg-success/10 text-success">
              <Check aria-hidden className="size-5" />
            </span>
            <DialogTitle className="mt-4">Thanks—we received it</DialogTitle>
            <DialogDescription className="mt-2">
              The beta team reads every report. Reference <code>{receipt}</code> if you follow up.
            </DialogDescription>
            <Button type="button" size="sm" className="mt-5" onClick={() => onOpenChange(false)}>
              Done
            </Button>
          </div>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Send feedback</DialogTitle>
              <DialogDescription>
                Report a bug, confusing step or missing feature. We include this page, your browser,
                app version and project release—never form values, query results or credentials.
              </DialogDescription>
            </DialogHeader>
            <form className="space-y-5" onSubmit={submit}>
              <fieldset>
                <legend className="mb-2 text-base font-medium text-foreground">What is it?</legend>
                <RadioGroup
                  value={kind}
                  onValueChange={(value) => setKind(value as FeedbackKind)}
                  disabled={sending.running}
                  className="flex flex-wrap gap-2"
                >
                  {KINDS.map((option) => (
                    <label
                      key={option.value}
                      htmlFor={`feedback-kind-${option.value}`}
                      className={`cursor-pointer rounded-md border px-3 py-2 text-base transition-colors focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background ${
                        kind === option.value
                          ? "border-foreground bg-muted text-foreground"
                          : "border-border text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      <RadioGroupItem
                        id={`feedback-kind-${option.value}`}
                        value={option.value}
                        className="sr-only"
                      />
                      {option.label}
                    </label>
                  ))}
                </RadioGroup>
              </fieldset>
              <Field id="feedback-summary" label="What happened?">
                <Textarea
                  id="feedback-summary"
                  value={summary}
                  onChange={(event) => setSummary(event.target.value)}
                  maxLength={300}
                  required
                  disabled={sending.running}
                  placeholder="One sentence is enough"
                  rows={3}
                />
              </Field>
              <Field
                id="feedback-details"
                label="More detail (optional)"
                hint="Do not include credentials, secrets or customer data. Secret-shaped text is removed before storage."
              >
                <Textarea
                  id="feedback-details"
                  value={details}
                  onChange={(event) => setDetails(event.target.value)}
                  maxLength={4000}
                  disabled={sending.running}
                  placeholder="What did you try, and what did you expect?"
                  rows={5}
                />
              </Field>
              <label className="flex items-start gap-2 text-base text-foreground">
                <Checkbox
                  checked={blocked}
                  onChange={(event) => setBlocked(event.target.checked)}
                  disabled={sending.running}
                  className="mt-0.5"
                />
                This blocked what I was trying to do
              </label>
              {sending.error ? <ErrorNotice message={sending.error} /> : null}
              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={sending.running}
                  onClick={() => onOpenChange(false)}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  size="sm"
                  loading={sending.running}
                  loadingText="Sending…"
                  disabled={!summary.trim()}
                >
                  Send feedback
                </Button>
              </div>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
