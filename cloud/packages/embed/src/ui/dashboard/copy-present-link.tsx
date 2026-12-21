"use client";

import { useState } from "react";
import { RiCheckLine as Copied, RiLinkM as LinkIcon } from "@remixicon/react";
import { Button } from "../button";

/**
 * Copies the present-mode link: this view (its filters and date range),
 * read-only and full-bleed. It opens for anyone who may see the dashboard;
 * someone signed out is asked to sign in.
 */
export function CopyPresentLink({ link }: { link: () => string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      title="Opens read-only for people who can see this dashboard"
      onClick={() =>
        void navigator.clipboard.writeText(link()).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1600);
        })
      }
    >
      {copied ? <Copied aria-hidden /> : <LinkIcon aria-hidden />}
      {copied ? "Copied" : "Copy view-only link"}
    </Button>
  );
}
