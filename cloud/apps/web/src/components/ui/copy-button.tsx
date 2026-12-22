"use client";

import { useState } from "react";
import { RiCheckLine as Check, RiFileCopyLine as Copy } from "@remixicon/react";

import { Button, type ButtonProps } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function CopyButton({
  value,
  label = "Copy",
  className,
  iconOnly = false,
  variant = "ghost",
}: {
  value: string;
  label?: string;
  className?: string;
  iconOnly?: boolean;
  variant?: ButtonProps["variant"];
}) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_500);
    } catch {
      setCopied(false);
    }
  }

  const shared = {
    type: "button" as const,
    variant,
    onClick: () => void copy(),
    "aria-label": copied ? `${label} copied` : label,
    className: cn(
      "h-8 shrink-0 gap-1.5 px-2.5 text-base font-medium [&_svg]:size-3.5",
      variant === "ghost" && "text-muted-foreground hover:text-foreground",
      iconOnly && "w-8 px-0",
      className,
    ),
  };
  // Only an icon needs a tooltip; a labelled button already says what it does.
  return iconOnly ? (
    <Button {...shared} size="icon" tooltip={copied ? "Copied" : label}>
      {copied ? <Check /> : <Copy />}
    </Button>
  ) : (
    <Button {...shared} size="sm">
      {copied ? <Check /> : <Copy />}
      {copied ? "Copied" : label}
    </Button>
  );
}
