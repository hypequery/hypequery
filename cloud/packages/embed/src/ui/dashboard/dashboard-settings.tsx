"use client";

import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../dialog";
import type { ChartDisplay } from "./lib/document";
import { DisplayOptionsForm } from "./tile-editor/display-controls";

/**
 * A dashboard's chart defaults: display options every chart takes
 * unless a tile sets its own. Opened from the dashboard's actions menu.
 */
export function DashboardSettings({
  open,
  onOpenChange,
  display,
  onDisplay,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  display: ChartDisplay | undefined;
  onDisplay: (display: ChartDisplay | undefined) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(88vh,760px)] max-w-xl flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle className="text-lg">Chart defaults</DialogTitle>
          <DialogDescription className="text-base">
            Every chart on this dashboard looks like this unless its own Display options say
            otherwise. Changes save as you make them.
          </DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          <DisplayOptionsForm type={null} display={display} onDisplay={onDisplay} />
        </div>
      </DialogContent>
    </Dialog>
  );
}
