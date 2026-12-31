"use client";

import { Toaster as Sonner } from "sonner";
import {
  RiAlertLine,
  RiCheckboxCircleLine,
  RiCloseCircleLine,
  RiInformationLine,
  RiLoader4Line,
} from "@remixicon/react";
import { useResolvedTheme } from "@/lib/client/browser-state";

export function Toaster() {
  const theme = useResolvedTheme();
  return (
    <Sonner
      theme={theme}
      position="bottom-right"
      richColors
      icons={{
        success: <RiCheckboxCircleLine className="size-4" />,
        info: <RiInformationLine className="size-4" />,
        warning: <RiAlertLine className="size-4" />,
        error: <RiCloseCircleLine className="size-4" />,
        loading: <RiLoader4Line className="size-4 animate-spin" />,
      }}
      toastOptions={{
        style: { boxShadow: "none" },
        classNames: {
          toast: "focus-visible:outline-2! focus-visible:outline-ring!",
          description: "whitespace-pre-line",
          // Toast actions look like our outline buttons, not Sonner's default black fill.
          actionButton:
            "bg-background! text-foreground! border! border-border! rounded-md! h-7! px-2.5! text-base! font-medium! hover:bg-bg-alt!",
          cancelButton:
            "bg-transparent! text-muted-foreground! rounded-md! h-7! px-2.5! text-base! hover:text-foreground!",
        },
      }}
    />
  );
}
