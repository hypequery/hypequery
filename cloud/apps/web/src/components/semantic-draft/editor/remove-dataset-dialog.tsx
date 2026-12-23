"use client";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** Confirms "Remove dataset" (from the dataset's ⋯ menu): it leaves the draft, not Production's data. */
export function RemoveDatasetDialog({
  open,
  onOpenChange: setOpen,
  name,
  error,
  onRemove,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  error?: string | null;
  /** Resolves true once the dataset is removed from the draft. */
  onRemove: () => Promise<boolean>;
}) {
  const [working, setWorking] = useState(false);
  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle className="pr-6 text-lg">Remove {name}?</DialogTitle>
            <DialogDescription>
              This removes the dataset, with its measures, dimensions and filters, from your draft.
              Production and your ClickHouse data are unaffected until you publish.
            </DialogDescription>
          </DialogHeader>
          {error ? (
            <p role="alert" className="text-base text-destructive">
              {error}
            </p>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              autoFocus
              onClick={() => setOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={working}
              onClick={async () => {
                setWorking(true);
                try {
                  if (await onRemove()) setOpen(false);
                } finally {
                  setWorking(false);
                }
              }}
            >
              Remove dataset
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
