"use client";
import { useRef, useState } from "react";
import { RiDownload2Line as Download } from "@remixicon/react";
import type { Row } from "../../protocol";
import { IconButton } from "../button";
import { downloadCsv, downloadPng, downloadXlsx } from "./export";
import { Popover, PopoverContent, PopoverTrigger } from "../popover";
import { cn } from "../utils";
import { ErrorNotice } from "../error-notice";

type ExportProps = {
  readonly title: string;
  readonly rows: readonly Row[];
  /** Column headers as the chart names its fields. */
  readonly labels: Readonly<Record<string, string>>;
  /** The element drawn into the PNG; none leaves PNG out. */
  readonly target?: () => HTMLElement | null;
  /** The host's own download of the whole result, e.g. streamed by its server. */
  readonly download?: (format: "csv" | "xlsx") => Promise<void>;
};

/**
 * The download choices themselves (CSV, XLSX, PNG), as a menu: `ExportMenu`
 * shows them under its own button, the answer card under its "More actions"
 * menu. `onDone` runs once a file has downloaded.
 */
export function ExportOptions({
  title,
  rows,
  labels,
  target,
  download,
  onDone,
}: ExportProps & { readonly onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const item =
    "flex w-full items-center rounded-md px-2 py-1.5 text-left text-base outline-none hover:bg-accent-soft focus-visible:bg-accent-soft";
  // One download at a time: a second click before the first re-renders starts nothing.
  const running = useRef(false);
  const run = (action: () => void | Promise<void>) => async () => {
    if (running.current) return;
    running.current = true;
    setProblem(null);
    setBusy(true);
    try {
      await action();
      onDone();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "The download failed.");
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return (
    <div role="menu" aria-label={`Download ${title}`}>
      <button
        type="button"
        role="menuitem"
        className={item}
        disabled={busy}
        onClick={run(() => (download ? download("csv") : downloadCsv(rows, title, { ...labels })))}
      >
        CSV
      </button>
      <button
        type="button"
        role="menuitem"
        className={item}
        disabled={busy}
        onClick={run(() =>
          download ? download("xlsx") : downloadXlsx(rows, title, { ...labels }),
        )}
      >
        Excel (.xlsx)
      </button>
      {target ? (
        <button
          type="button"
          role="menuitem"
          className={item}
          disabled={busy}
          onClick={run(async () => {
            const node = target();
            if (!node) throw new Error("Nothing to draw yet.");
            await downloadPng(node, title);
          })}
        >
          Image (.png)
        </button>
      ) : null}
      {busy ? (
        <p role="status" className="px-2 py-1 text-xs text-muted-foreground">
          Preparing the file…
        </p>
      ) : download ? (
        <p className="px-2 py-1 text-xs text-muted-foreground">Every row, up to 1M.</p>
      ) : null}
      {problem ? <ErrorNotice message={problem} className="px-2 py-1" /> : null}
    </div>
  );
}

/**
 * Download what a card or tile shows: its rows as CSV or XLSX, its picture
 * as PNG. With `download`, the host builds the file on its server from the
 * whole result; without, it is built here from the rows in hand.
 */
export function ExportMenu({
  disabled = false,
  className,
  ...options
}: ExportProps & {
  /** Off while the rows are being replaced, e.g. a rerun: what would download isn't what loads. */
  readonly disabled?: boolean;
  readonly className?: string;
}) {
  const [open, setOpen] = useState(false);
  // Disabled closes it for good: it doesn't reopen by itself once enabled again.
  const [wasDisabled, setWasDisabled] = useState(disabled);
  if (disabled !== wasDisabled) {
    setWasDisabled(disabled);
    if (disabled) setOpen(false);
  }
  return (
    <Popover open={open && !disabled} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <IconButton
          type="button"
          variant="ghost"
          tooltip={disabled ? "Download (available once the chart updates)" : "Download"}
          disabled={disabled}
          className={cn("size-7 text-muted-foreground [&_svg]:size-3.5", className)}
        >
          <Download aria-hidden />
        </IconButton>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-44 rounded-lg p-1">
        <ExportOptions {...options} onDone={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}
