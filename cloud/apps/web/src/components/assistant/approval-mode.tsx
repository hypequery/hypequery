"use client";
import { useCallback, useSyncExternalStore } from "react";
import {
  RiArrowDownSLine as ChevronDown,
  RiCheckLine as Check,
  RiShieldCheckLine as Shield,
  RiFlashlightLine as Flash,
} from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { ApprovalMode } from "@/lib/assistant/changes";
import { cn } from "@/lib/utils";

const KEY = (draftId: string) => `hypequery:approval:${draftId}`;
const CHANGE = "hypequery:approval-change";

function read(draftId: string): ApprovalMode {
  try {
    return window.localStorage.getItem(KEY(draftId)) === "auto" ? "auto" : "ask";
  } catch {
    return "ask";
  }
}

/**
 * Whether the assistant's edits in this draft wait for approval. Approval is
 * the default; the member's choice is remembered per draft in this browser.
 */
export function useApprovalMode(draftId: string | null) {
  const mode = useSyncExternalStore(
    (notify) => {
      // Another tab changing the mode updates this one too.
      window.addEventListener(CHANGE, notify);
      window.addEventListener("storage", notify);
      return () => {
        window.removeEventListener(CHANGE, notify);
        window.removeEventListener("storage", notify);
      };
    },
    () => (draftId ? read(draftId) : "ask"),
    () => "ask" as const,
  );
  const setMode = useCallback(
    (next: ApprovalMode) => {
      if (!draftId) return;
      try {
        if (next === "auto") window.localStorage.setItem(KEY(draftId), "auto");
        else window.localStorage.removeItem(KEY(draftId));
      } catch {
        /* Without storage the choice lasts until the page reloads. */
      }
      window.dispatchEvent(new Event(CHANGE));
    },
    [draftId],
  );
  return [mode, setMode] as const;
}

const MODES: Record<
  ApprovalMode,
  { label: string; short: string; detail: string; icon: typeof Shield }
> = {
  ask: {
    label: "Ask before applying",
    short: "Ask first",
    detail: "Changes wait in the chat until you apply them.",
    icon: Shield,
  },
  auto: {
    label: "Auto-apply",
    short: "Auto-apply",
    detail: "Changes go straight into the draft; undo any of them from the chat.",
    icon: Flash,
  },
};

/** The composer's mode picker (design "Mode: Edit model"): how assistant edits land. */
export function ApprovalModePicker({
  mode,
  onChange,
  disabled,
}: {
  mode: ApprovalMode;
  onChange: (mode: ApprovalMode) => void;
  disabled?: boolean;
}) {
  const Current = MODES[mode].icon;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={disabled}
          data-slot="approval-mode"
          aria-label={`Edits: ${MODES[mode].label}`}
          className={cn(
            "h-6 gap-1 rounded-md bg-bg-alt px-2 text-xs font-normal [&_svg]:size-3",
            mode === "auto" && "border-draft/30 bg-draft-soft text-draft",
          )}
        >
          <Current aria-hidden className="size-3.5" />
          <span className="hidden sm:inline">{MODES[mode].short}</span>
          <ChevronDown aria-hidden className="size-3" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 rounded-xl p-1.5">
        <p className="px-2.5 pb-1 pt-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          When the assistant edits this draft
        </p>
        {(Object.keys(MODES) as ApprovalMode[]).map((option) => {
          const Icon = MODES[option].icon;
          return (
            <Button
              key={option}
              type="button"
              variant="ghost"
              size="sm"
              aria-pressed={option === mode}
              onClick={() => onChange(option)}
              className="h-auto w-full items-start justify-start gap-2.5 whitespace-normal rounded-lg px-2.5 py-2 text-left font-normal"
            >
              <Icon aria-hidden className="mt-0.5 size-4 shrink-0" />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="text-base font-medium">{MODES[option].label}</span>
                <span className="text-base text-muted-foreground">{MODES[option].detail}</span>
              </span>
              {option === mode ? (
                <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-accent" />
              ) : null}
            </Button>
          );
        })}
      </PopoverContent>
    </Popover>
  );
}
