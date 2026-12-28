"use client";

import { useState } from "react";
import {
  RiArrowDownSLine as ChevronDown,
  RiCheckLine as Check,
  RiExternalLinkLine as External,
} from "@remixicon/react";

import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

/**
 * Copies a default value; the arrow beside it copies a more specific one
 * (each option says what it is for), and can open the value elsewhere, e.g.
 * a prompt in Claude, in a new window.
 */
export function SplitCopyButton({
  value,
  label,
  options,
  menuLabel,
  optionsLabel,
  links = [],
  linksLabel,
}: {
  value: string;
  label: string;
  options: readonly { readonly label: string; readonly value: string }[];
  /** Names the arrow, e.g. "Copy a prompt for one way". */
  menuLabel: string;
  /** A heading over the options, e.g. "Copy a prompt for". */
  optionsLabel?: string;
  /** Places to open the value in, each in a new window. */
  links?: readonly { readonly label: string; readonly href: string }[];
  /** A heading over the links, e.g. "Open in". */
  linksLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);
  const copy = async (option: { label: string; value: string }) => {
    try {
      await navigator.clipboard.writeText(option.value);
      setCopied(option.label);
      window.setTimeout(() => {
        setCopied(null);
        setOpen(false);
      }, 900);
    } catch {
      setCopied(null);
    }
  };
  return (
    <div className="inline-flex">
      <CopyButton value={value} label={label} variant="outline" className="rounded-r-none" />
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon"
            tooltip={menuLabel}
            className="size-8 rounded-l-none border-l-0 [&_svg]:size-3.5"
          >
            <ChevronDown />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="w-64 rounded-xl p-1.5">
          {links.length ? (
            <div role="group" aria-label={linksLabel ?? "Open in"} className="pb-1">
              {linksLabel ? <MenuHeading>{linksLabel}</MenuHeading> : null}
              {links.map((link) => (
                <Button
                  key={link.label}
                  asChild
                  variant="ghost"
                  size="sm"
                  className="w-full justify-between text-base font-normal"
                >
                  <a
                    href={link.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => setOpen(false)}
                  >
                    {link.label}
                    <External aria-hidden className="size-3.5 text-muted-foreground" />
                    <span className="sr-only"> (opens in a new window)</span>
                  </a>
                </Button>
              ))}
            </div>
          ) : null}
          {links.length ? <div className="-mx-1.5 my-1 h-px bg-border" /> : null}
          {optionsLabel ? <MenuHeading>{optionsLabel}</MenuHeading> : null}
          {options.map((option) => (
            <Button
              key={option.label}
              type="button"
              variant="ghost"
              size="sm"
              className="w-full justify-between text-base font-normal"
              onClick={() => void copy(option)}
            >
              {option.label}
              {copied === option.label ? <Check aria-label="Copied" className="size-3.5" /> : null}
            </Button>
          ))}
        </PopoverContent>
      </Popover>
    </div>
  );
}

function MenuHeading({ children }: { children: string }) {
  return <p className="px-2 pt-1 pb-0.5 text-xs font-medium text-muted-foreground">{children}</p>;
}
