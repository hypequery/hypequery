"use client";

import { THEME_OPTIONS, useThemeMode } from "@/components/app/theme-toggle";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/** The colour theme as one row in the account menu: its name, and a dropdown of Light, Dark and System. */
export function ThemeMenu() {
  const { mode, mounted, selectMode } = useThemeMode();
  return (
    <div className="flex items-center justify-between gap-3 px-2 py-1.5 text-base">
      <span className="text-muted-foreground">Theme</span>
      <Select
        value={mounted ? mode : undefined}
        onValueChange={(value) => selectMode(value as (typeof THEME_OPTIONS)[number]["value"])}
      >
        <SelectTrigger aria-label="Theme" className="h-7 w-28 gap-1.5 px-2 text-base">
          <SelectValue placeholder="System" />
        </SelectTrigger>
        <SelectContent align="end">
          {THEME_OPTIONS.map(({ value, label, icon: Icon }) => (
            <SelectItem key={value} value={value} className="text-base">
              <span className="flex items-center gap-2">
                <Icon aria-hidden className="size-3.5 text-muted-foreground" />
                {label}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
