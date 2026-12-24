"use client";

import type { ReactNode } from "react";
import { RiArrowLeftLine as Back } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export type SidePaneTab = "dashboard" | "trace";

/**
 * Production chat's one side pane: the dashboard beside the chat and
 * an answer's trace share it, so the chat never has three columns. Tabs show
 * only when both have something; opening one switches to it without closing
 * the other. Below `lg` the pane is full screen, with Back.
 */
export function ChatSidePane({
  dashboard,
  trace,
  tab,
  onTab,
  onBack,
}: {
  dashboard: ReactNode | null;
  trace: ReactNode | null;
  tab: SidePaneTab;
  onTab: (tab: SidePaneTab) => void;
  /** Below `lg`: closes what is shown, back to the chat. */
  onBack: () => void;
}) {
  const both = dashboard !== null && trace !== null;
  const shown: SidePaneTab = both ? tab : trace !== null ? "trace" : "dashboard";
  return (
    <div
      data-slot="chat-side-pane"
      className="flex min-h-0 flex-1 flex-col bg-bg duration-200 animate-in fade-in-0 slide-in-from-right-8 motion-reduce:animate-none"
    >
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 lg:hidden">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="gap-1.5 text-muted-foreground"
          onClick={onBack}
        >
          <Back aria-hidden className="size-4" />
          Back to the chat
        </Button>
      </div>
      {both ? (
        <div
          role="tablist"
          aria-label="Side pane"
          className="flex shrink-0 gap-1 border-b border-border px-3"
        >
          {(["dashboard", "trace"] as const).map((name) => (
            <Button
              key={name}
              type="button"
              variant="ghost"
              size="sm"
              role="tab"
              aria-selected={shown === name}
              className={cn(
                "-mb-px border-b-2 px-2.5 hover:bg-transparent",
                shown === name
                  ? "border-foreground text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )}
              onClick={() => onTab(name)}
            >
              {name === "trace" ? "Explain" : "Dashboard"}
            </Button>
          ))}
        </div>
      ) : null}
      {/* Both stay mounted, so switching tabs keeps the dashboard's state and the trace's. */}
      {dashboard !== null ? (
        <div
          role={both ? "tabpanel" : undefined}
          aria-label="Dashboard"
          className={cn("flex min-h-0 flex-1 flex-col", shown !== "dashboard" && "hidden")}
        >
          {dashboard}
        </div>
      ) : null}
      {trace !== null ? (
        <div
          role={both ? "tabpanel" : undefined}
          aria-label="Explain"
          className={cn("flex min-h-0 flex-1 flex-col", shown !== "trace" && "hidden")}
        >
          {trace}
        </div>
      ) : null}
    </div>
  );
}
