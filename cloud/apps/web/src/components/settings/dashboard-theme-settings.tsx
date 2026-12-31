"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { RiCheckLine as Check } from "@remixicon/react";
import { DashboardThemeScope } from "@/components/dashboards/theme/dashboard-theme-scope";
import { ThemePreview, ThemeSwatches } from "@/components/dashboards/theme/theme-preview";
import { Button } from "@/components/ui/button";
import { FormStatus } from "@/components/ui/form-status";
import { Input } from "@/components/ui/input";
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

const inputOf = ({ palette, custom }: DashboardThemeInput): DashboardThemeInput => ({
  palette,
  custom,
});

function Option({
  checked,
  disabled,
  onSelect,
  children,
}: {
  checked: boolean;
  disabled: boolean;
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
      disabled={disabled}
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
 * Settings › Dashboards: the chart colours of every dashboard in the project.
 * A palette is a starting point: changing any of its colours makes it Custom.
 */
export function DashboardThemeSettings({
  theme: initial,
  canManage,
}: {
  theme: DashboardTheme;
  canManage: boolean;
}) {
  const router = useRouter();
  const [theme, setTheme] = useState(initial);
  const [draft, setDraft] = useState<DashboardThemeInput>(() => inputOf(initial));
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const colors = customFrom(draft);
  const changed = JSON.stringify(draft) !== JSON.stringify(inputOf(theme));

  function change(next: DashboardThemeInput) {
    setDraft(next);
    setSaved(false);
    setError(null);
  }

  function setColor(scheme: ColorScheme, index: number, color: string) {
    const next = colors[scheme].map((current, at) =>
      at === index ? color.toLowerCase() : current,
    );
    change({ palette: "custom", custom: { ...colors, [scheme]: next } });
  }

  async function save() {
    setSaving(true);
    setError(null);
    const result = await saveDashboardTheme(draft, theme.revision);
    setSaving(false);
    if (result.ok) {
      setTheme(result.value);
      setDraft(inputOf(result.value));
      setSaved(true);
      // Dashboards already visited draw again in the new colours.
      router.refresh();
      return;
    }
    // A teammate saved first: theirs is the one to save over next, the draft stays.
    if (result.current) setTheme(result.current);
    setError(result.message);
  }

  return (
    <div className="max-w-2xl space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div role="radiogroup" aria-label="Palette" className="space-y-0.5">
          {PALETTE_KEYS.map((key) => (
            <Option
              key={key}
              checked={draft.palette === key}
              disabled={!canManage}
              onSelect={() => change({ palette: key, custom: null })}
            >
              <DashboardThemeScope theme={{ palette: key, custom: null }}>
                <ThemeSwatches />
              </DashboardThemeScope>
              {DASHBOARD_PALETTES[key].name}
            </Option>
          ))}
          <Option
            checked={draft.palette === "custom"}
            disabled={!canManage}
            onSelect={() =>
              draft.palette !== "custom" && change({ palette: "custom", custom: colors })
            }
          >
            <DashboardThemeScope theme={{ palette: "custom", custom: colors }}>
              <ThemeSwatches />
            </DashboardThemeScope>
            Custom
          </Option>
        </div>
        <div className="space-y-3">
          <DashboardThemeScope theme={draft} className="block">
            <ThemePreview />
          </DashboardThemeScope>
          {canManage ? (
            <div role="group" aria-label="Colours" className="space-y-2">
              <p className="text-base text-muted-foreground">Change any colour to make your own.</p>
              {(["light", "dark"] as const).map((scheme) => (
                <div key={scheme} className="flex items-center gap-2">
                  <span className="w-9 text-base capitalize text-muted-foreground">{scheme}</span>
                  {colors[scheme].map((color, index) => (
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
        </div>
      </div>
      {canManage ? (
        <div className="flex items-center gap-3">
          <Button
            type="button"
            size="sm"
            onClick={save}
            disabled={!changed}
            loading={saving}
            loadingText="Saving…"
          >
            Save
          </Button>
          <FormStatus
            error={error}
            success={saved ? "Saved. Every dashboard uses it now." : null}
          />
        </div>
      ) : (
        <p className="text-base text-text-dim">
          Ask an organisation owner or admin to change this.
        </p>
      )}
    </div>
  );
}
