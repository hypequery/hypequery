"use client";

import { useState, type ReactNode } from "react";
import { RiCheckLine as Check, RiPaletteLine as PaletteIcon } from "@remixicon/react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { saveDashboardTheme } from "@/lib/dashboards/client";
import {
  DASHBOARD_PALETTES,
  PALETTE_KEYS,
  customFrom,
  type ColorScheme,
  type DashboardTheme,
  type DashboardThemeInput,
} from "@/lib/dashboards/theme";
import { cn } from "@/lib/utils";
import { DashboardThemeScope } from "./dashboard-theme-scope";
import { ThemePreview, ThemeSwatches } from "./theme-preview";
import { ErrorNotice } from "@/components/ui/error-notice";

function Option({
  checked,
  onSelect,
  children,
}: {
  checked: boolean;
  onSelect: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      role="radio"
      aria-checked={checked}
      onClick={onSelect}
      className={cn(
        "h-8 w-full justify-start gap-3 px-2 text-base font-normal",
        checked && "bg-accent-soft",
      )}
    >
      {children}
      {checked ? <Check aria-hidden className="ml-auto text-foreground" /> : null}
    </Button>
  );
}

/**
 * The project's dashboard theme, for Developers and Admins: a preset
 * palette or custom colours, previewed live and saved for every dashboard.
 */
export function DashboardThemePicker({
  theme,
  onChange,
}: {
  theme: DashboardTheme;
  /** Called with the saved theme, or the current one when a teammate saved first. */
  onChange: (theme: DashboardTheme) => void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<DashboardThemeInput>(theme);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function toggle(next: boolean) {
    if (next) {
      setDraft({ palette: theme.palette, custom: theme.custom });
      setError(null);
    }
    setOpen(next);
  }

  function setColor(scheme: ColorScheme, index: number, color: string) {
    const custom = draft.custom ?? customFrom(draft);
    const colors = [...customFrom({ palette: "custom", custom })[scheme]];
    colors[index] = color.toLowerCase();
    setDraft({ palette: "custom", custom: { ...custom, [scheme]: colors } });
  }

  async function save() {
    setSaving(true);
    setError(null);
    const result = await saveDashboardTheme(draft, theme.revision);
    setSaving(false);
    if (result.ok) {
      onChange(result.value);
      setOpen(false);
      return;
    }
    if (result.current) onChange(result.current);
    setError(result.message);
  }

  const custom = draft.palette === "custom" ? customFrom(draft) : null;
  return (
    <Popover open={open} onOpenChange={toggle}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          <PaletteIcon aria-hidden="true" />
          Theme
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[320px] space-y-3 rounded-lg p-3">
        <div>
          <h2 className="text-lg font-semibold text-foreground">Dashboard theme</h2>
          <p className="mt-0.5 text-base leading-relaxed text-muted-foreground">
            Applies to every dashboard in this project.
          </p>
        </div>
        <div role="radiogroup" aria-label="Palette" className="space-y-0.5">
          {PALETTE_KEYS.map((key) => (
            <Option
              key={key}
              checked={draft.palette === key}
              onSelect={() => setDraft({ palette: key, custom: null })}
            >
              <DashboardThemeScope theme={{ palette: key, custom: null }}>
                <ThemeSwatches />
              </DashboardThemeScope>
              {DASHBOARD_PALETTES[key].name}
            </Option>
          ))}
          <Option
            checked={draft.palette === "custom"}
            onSelect={() =>
              draft.palette !== "custom" &&
              setDraft({ palette: "custom", custom: customFrom(draft) })
            }
          >
            <DashboardThemeScope theme={draft}>
              <ThemeSwatches />
            </DashboardThemeScope>
            Custom
          </Option>
        </div>
        {custom ? (
          <div className="space-y-2">
            {(["light", "dark"] as const).map((scheme) => (
              <div key={scheme} className="flex items-center gap-2">
                <span className="w-9 text-base capitalize text-muted-foreground">{scheme}</span>
                {custom[scheme].map((color, index) => (
                  <Input
                    key={index}
                    type="color"
                    aria-label={`${scheme === "light" ? "Light" : "Dark"} colour ${index + 1}`}
                    value={color}
                    onChange={(event) => setColor(scheme, index, event.target.value)}
                    className="size-6 shrink-0 cursor-pointer rounded-md p-0.5"
                  />
                ))}
              </div>
            ))}
          </div>
        ) : null}
        <DashboardThemeScope theme={draft} className="block">
          <ThemePreview />
        </DashboardThemeScope>
        {error ? <ErrorNotice message={error} /> : null}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => toggle(false)}>
            Cancel
          </Button>
          <Button type="button" size="sm" onClick={save} disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
