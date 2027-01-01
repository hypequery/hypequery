"use client";

import { useRef, useState, type ReactNode } from "react";
import { Button } from "../../button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../dialog";
import { cn } from "../../utils";

/**
 * The window a tile editor opens in, one size whatever the tile. Closing it
 * with changes asks first, as leaving the tile's own page does.
 */
export function EditorDialog({
  open,
  onOpenChange,
  title,
  description,
  wide = false,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  /** For screen readers: the dialog's purpose, not shown. */
  description: string;
  /** Room for the dataset's fields beside the editor. */
  wide?: boolean;
  /** The editor's form; it says when it holds changes. */
  children: (editor: { onDirty: (dirty: boolean) => void; close: () => void }) => ReactNode;
}) {
  const content = useRef<HTMLDivElement>(null);
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState(false);
  const close = () => {
    setAsking(false);
    setDirty(false);
    onOpenChange(false);
  };
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(next) => (next ? onOpenChange(true) : dirty ? setAsking(true) : close())}
      >
        <DialogContent
          ref={content}
          className={cn(
            "flex h-[min(88vh,820px)] max-w-5xl flex-col overflow-hidden p-5 sm:p-6",
            wide && "max-w-7xl",
          )}
          // The dialog itself takes focus, not the title, which would select a saved one.
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement | null)?.focus();
          }}
        >
          <DialogHeader className="space-y-0.5">
            <DialogTitle className="text-lg">{title}</DialogTitle>
            <DialogDescription className="sr-only">{description}</DialogDescription>
          </DialogHeader>
          {open ? children({ onDirty: setDirty, close }) : null}
        </DialogContent>
      </Dialog>
      <Dialog open={open && asking} onOpenChange={setAsking}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Apply your changes?</DialogTitle>
            <DialogDescription className="sr-only">
              This tile has changes that aren&apos;t saved.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={close}>
              Discard changes
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                // The editor's own form, as its save button does; it closes once saved.
                content.current?.querySelector("form")?.requestSubmit();
                setAsking(false);
              }}
            >
              Apply changes
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
