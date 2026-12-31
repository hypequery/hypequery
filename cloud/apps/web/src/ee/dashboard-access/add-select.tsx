"use client";

import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select";

/** A small dropdown that does something with what is picked, and keeps no value. */
export function AddSelect({
  label,
  text,
  options,
  busy,
  onPick,
}: {
  label: string;
  text: string;
  options: readonly { readonly id: string; readonly name: string }[];
  busy: boolean;
  onPick: (id: string) => void;
}) {
  if (!options.length) return null;
  return (
    <Select value="" onValueChange={onPick} disabled={busy}>
      <SelectTrigger aria-label={label} className="h-7 w-auto gap-1 text-muted-foreground">
        {text}
      </SelectTrigger>
      <SelectContent>
        {options.map((option) => (
          <SelectItem key={option.id} value={option.id}>
            {option.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
