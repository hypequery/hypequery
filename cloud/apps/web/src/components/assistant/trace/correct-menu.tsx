"use client";

import { useState } from "react";
import {
  RiAddLine as Measure,
  RiArrowDownSLine as Open,
  RiBookOpenLine as Glossary,
  RiEqualizerLine as Convention,
  RiPencilLine as Pencil,
  RiPriceTag3Line as Synonym,
} from "@remixicon/react";
import type { ReadingPart } from "@hypequery/embed/internal/ui";
import { ActionMenu, ActionMenuItem } from "@/components/ui/action-menu";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { correctionsFor, type CorrectionKind } from "./correction-options";

const ICONS: Record<CorrectionKind, typeof Glossary> = {
  glossary: Glossary,
  synonym: Synonym,
  measure: Measure,
  convention: Convention,
};

/** "Correct ▾" on a step: what can be changed in your definitions or the dataset. */
export function CorrectMenu({
  part,
  onPick,
}: {
  part: ReadingPart;
  onPick: (kind: CorrectionKind) => void;
}) {
  const [open, setOpen] = useState(false);
  const items = correctionsFor(part);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          data-slot="correct-menu"
          className="h-7 gap-1 px-2 text-sm [&_svg]:size-3.5"
        >
          <Pencil aria-hidden />
          Correct
          <Open aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 max-w-[calc(100vw-2rem)] rounded-lg p-1">
        <ActionMenu label="Correct this step">
          {items.map((item) => {
            const Icon = ICONS[item.kind];
            return (
              <ActionMenuItem
                key={item.kind}
                onSelect={() => {
                  setOpen(false);
                  onPick(item.kind);
                }}
              >
                <Icon aria-hidden />
                {item.label}
              </ActionMenuItem>
            );
          })}
        </ActionMenu>
      </PopoverContent>
    </Popover>
  );
}
