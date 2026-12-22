"use client";

import { useEffect } from "react";
import { RiComputerLine as Monitor, RiMoonLine as Moon, RiSunLine as Sun } from "@remixicon/react";

import { IconButton } from "@/components/ui/button";
import { setLocalStorageItem, useHydrated, useLocalStorageItem } from "@/lib/client/browser-state";
import { cn } from "@/lib/utils";

type ThemeMode = "light" | "dark" | "system";

const THEME_STORAGE_KEY = "hypequery-theme";
const OPTIONS: Array<{
  value: ThemeMode;
  label: string;
  icon: typeof Sun;
}> = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "system", label: "System", icon: Monitor },
];

function resolveTheme(mode: ThemeMode) {
  if (mode !== "system") return mode;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function applyTheme(mode: ThemeMode) {
  const resolved = resolveTheme(mode);
  document.documentElement.classList.toggle("dark", resolved === "dark");
  document.documentElement.dataset.theme = resolved;
}

/** The chosen colour theme, kept in local storage and applied to the page, following the system when asked. */
export function useThemeMode() {
  const mounted = useHydrated();
  const stored = useLocalStorageItem(THEME_STORAGE_KEY);
  const mode: ThemeMode =
    stored === "light" || stored === "dark" || stored === "system" ? stored : "system";

  useEffect(() => {
    if (!mounted) return;

    applyTheme(mode);
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const handleSystemChange = () => {
      if (mode === "system") applyTheme("system");
    };

    media.addEventListener("change", handleSystemChange);
    return () => media.removeEventListener("change", handleSystemChange);
  }, [mode, mounted]);

  function selectMode(nextMode: ThemeMode) {
    setLocalStorageItem(THEME_STORAGE_KEY, nextMode);
    applyTheme(nextMode);
  }

  return { mode, mounted, selectMode };
}

export const THEME_OPTIONS = OPTIONS;

/** The theme as three icon buttons in a pill, for pages without a menu (sign-in). */
export function ThemeToggle() {
  const { mode, mounted, selectMode } = useThemeMode();
  return (
    <div
      role="group"
      aria-label="Colour theme"
      className="inline-flex items-center gap-0.5 rounded-full border border-border bg-bg-card/75 p-1 backdrop-blur-sm"
    >
      {OPTIONS.map(({ value, label, icon: Icon }) => {
        const active = mounted && mode === value;

        return (
          <IconButton
            key={value}
            type="button"
            variant="ghost"
            tooltip={label}
            aria-label={`${label} theme`}
            aria-pressed={active}
            title={label}
            onClick={() => selectMode(value)}
            className={cn(
              "h-7 w-7 rounded-full",
              active
                ? "bg-foreground text-background hover:bg-foreground/90 hover:text-background"
                : "text-text-dim hover:text-foreground",
            )}
          >
            <Icon className="size-3.5" />
          </IconButton>
        );
      })}
    </div>
  );
}
